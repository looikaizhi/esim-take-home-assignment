import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { Clock } from '../../shared/clock.js';
import { Config } from '../../shared/config.js';
import { PlatformRefused } from '../platform-refused.js';

const TIMEOUT_MS = 10_000;

/** Lazada answered with an error: it did not do what it was asked. */
export class LazadaRefused extends PlatformRefused {
  constructor(code: string, message: string) {
    super('Lazada', code, message);
  }
}

/** Lazada could not be reached, or answered in a way we cannot read: it may or may not have done it. */
export class LazadaUnreachable extends Error {}

/** Errors that mean the access token is no good, whatever its expiry time says. */
export const TOKEN_REFUSED = ['IllegalAccessToken'];

/** Errors that say "not now" rather than "no": too many calls, or a service that timed out. */
const NOT_NOW = ['ApiCallLimit', 'AppCallLimit', 'SellerCallLimit', 'ServiceTimeout', '901'];

const envelope = z.looseObject({
  code: z.union([z.string(), z.number()]).transform(String),
  type: z.string().nullish(),
  message: z.string().nullish(),
});

/** Parameters as Lazada takes them: text, with a list or object as JSON. */
export type Params = Record<string, string | number | undefined>;

/**
 * Lazada Open Platform, as its documents describe it. Every call carries app_key, a timestamp in
 * milliseconds and sign_method, and is signed with HMAC-SHA256 of the API path followed by every
 * parameter's name and value, sorted by name. A GET takes its parameters in the address; a POST
 * its own parameters in a form body.
 */
@Injectable()
export class LazadaApi {
  constructor(
    private readonly config: Config,
    private readonly clock: Clock,
  ) {}

  /** A shop's call. Returns the whole answer: some have their fields in "data", some in "result". */
  call(method: 'GET' | 'POST', path: string, accessToken: string, params: Params = {}): Promise<unknown> {
    return this.send(this.config.lazada.baseUrl, method, path, params, { access_token: accessToken });
  }

  /** A call to get or refresh tokens, at the authorization service. */
  authCall(path: string, params: Params): Promise<unknown> {
    return this.send(`${this.config.lazada.authUrl}/rest`, 'POST', path, params, {});
  }

  /** Whether a push came from Lazada: HMAC-SHA256 of our app key and its body, in its Authorization header. */
  isFromLazada(rawBody: string, authorization: string | undefined): boolean {
    if (!authorization) return false;
    const expected = Buffer.from(createHmac('sha256', this.config.lazada.appSecret).update(this.config.lazada.appKey + rawBody).digest('hex'));
    const given = Buffer.from(authorization.toLowerCase());
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  private async send(base: string, method: string, path: string, params: Params, access: Params): Promise<unknown> {
    const own = Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined).map(([name, value]) => [name, String(value)]));
    const system: Record<string, string> = {
      app_key: this.config.lazada.appKey,
      timestamp: String(this.clock.now().getTime()),
      sign_method: 'sha256',
      ...(access as Record<string, string>),
    };
    const sign = lazadaSign(this.config.lazada.appSecret, path, { ...system, ...own });
    const query = new URLSearchParams({ ...system, ...(method === 'GET' ? own : {}), sign });
    let response: Response;
    try {
      response = await fetch(`${base}${path}?${query}`, {
        method,
        headers: method === 'POST' ? { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' } : {},
        body: method === 'POST' ? new URLSearchParams(own).toString() : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new LazadaUnreachable(`Lazada did not answer (${error instanceof Error ? error.name : 'unknown'})`);
    }
    if (response.status >= 500) throw new LazadaUnreachable(`Lazada answered ${response.status}`);
    const parsed = envelope.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) throw new LazadaUnreachable(`Lazada answered ${response.status} without an answer we can read`);
    const { code, type, message } = parsed.data;
    if (code !== '0') {
      // A backend error of Lazada's, or a limit: it is to be tried again later.
      if (type === 'ISP' || NOT_NOW.includes(code)) throw new LazadaUnreachable(`Lazada answered ${code}`);
      throw new LazadaRefused(code, message ?? '');
    }
    if (!response.ok) throw new LazadaUnreachable(`Lazada answered ${response.status}`);
    return parsed.data;
  }
}

/** The signature of a call: upper-case hex HMAC-SHA256 of the path and the sorted names and values. */
export function lazadaSign(secret: string, path: string, params: Record<string, string>): string {
  const joined = Object.keys(params)
    .filter((name) => params[name] !== '')
    .sort()
    .map((name) => name + params[name])
    .join('');
  return createHmac('sha256', secret).update(path + joined).digest('hex').toUpperCase();
}
