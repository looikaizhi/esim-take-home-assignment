import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { Clock } from '../../shared/clock.js';
import { Config } from '../../shared/config.js';
import { PlatformRefused } from '../platform-refused.js';

const TIMEOUT_MS = 10_000;

/** Shopee answered with an error: it did not do what it was asked. */
export class ShopeeRefused extends PlatformRefused {
  constructor(code: string, message: string) {
    super('Shopee', code, message);
  }
}

/** Shopee could not be reached, or answered in a way we cannot read: it may or may not have done it. */
export class ShopeeUnreachable extends Error {}

/** Errors that mean the access token is no good, whatever its expiry time says. */
export const TOKEN_REFUSED = ['error_auth', 'invalid_access_token', 'invalid_acceess_token', 'error_token'];

// Some answers, such as get_shop_info's, carry their fields beside these, not in "response".
const envelope = z.looseObject({
  error: z.string().nullish(),
  message: z.string().nullish(),
  response: z.unknown().optional(),
});

/** One shop's call: Shopee's id of the shop, and its access token. */
export interface ShopAccess {
  shopId: number;
  accessToken: string;
}

/** A GET's go in the address, and must be plain values or lists of them; a POST's in its body. */
type Params = Record<string, unknown>;

/**
 * Shopee Open Platform v2, as its documents describe it. Every call is signed with HMAC-SHA256 of
 * partner_id, the path, the timestamp and, for a shop's call, its access token and shop id. A
 * GET takes its parameters in the address, a POST in a JSON body.
 */
@Injectable()
export class ShopeeApi {
  constructor(
    private readonly config: Config,
    private readonly clock: Clock,
  ) {}

  /** A public call, such as getting or refreshing a token. The whole answer: these have no "response". */
  async publicPost(path: string, body: object): Promise<unknown> {
    const timestamp = this.timestamp();
    const sign = this.sign(`${this.config.shopee.partnerId}${path}${timestamp}`);
    const query = new URLSearchParams({ partner_id: String(this.config.shopee.partnerId), timestamp: String(timestamp), sign });
    return this.send('POST', `${path}?${query}`, { ...body, partner_id: this.config.shopee.partnerId }, true);
  }

  /** A shop's call. Returns its "response", or the whole answer when it has none. */
  async shopCall(method: 'GET' | 'POST', path: string, shop: ShopAccess, params: Params = {}): Promise<unknown> {
    const timestamp = this.timestamp();
    const { partnerId } = this.config.shopee;
    const sign = this.sign(`${partnerId}${path}${timestamp}${shop.accessToken}${shop.shopId}`);
    const query = new URLSearchParams({
      partner_id: String(partnerId),
      timestamp: String(timestamp),
      access_token: shop.accessToken,
      shop_id: String(shop.shopId),
      sign,
    });
    if (method === 'GET') {
      for (const [name, value] of Object.entries(params)) {
        if (value === undefined) continue;
        for (const one of Array.isArray(value) ? (value as unknown[]) : [value]) query.append(name, String(one));
      }
    }
    return this.send(method, `${path}?${query}`, method === 'POST' ? params : undefined, false);
  }

  /** Whether a push came from Shopee: HMAC-SHA256 of our address, "|" and its body, in its Authorization header. */
  isFromShopee(url: string, rawBody: string, authorization: string | undefined): boolean {
    if (!authorization) return false;
    const expected = Buffer.from(this.sign(`${url}|${rawBody}`));
    const given = Buffer.from(authorization);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  private async send(method: string, pathAndQuery: string, body: object | undefined, whole: boolean): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(this.config.shopee.baseUrl + pathAndQuery, {
        method,
        headers: body ? { 'content-type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new ShopeeUnreachable(`Shopee did not answer (${error instanceof Error ? error.name : 'unknown'})`);
    }
    // An error comes as JSON too, with or without an HTTP error status.
    // A server error is Shopee being down, whatever its body says: only a 2xx or 4xx is an answer.
    if (response.status >= 500) throw new ShopeeUnreachable(`Shopee answered ${response.status}`);
    const parsed = envelope.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) throw new ShopeeUnreachable(`Shopee answered ${response.status} without an answer we can read`);
    const { error, message, response: answer } = parsed.data;
    if (error) throw new ShopeeRefused(error, message ?? '');
    if (!response.ok) throw new ShopeeUnreachable(`Shopee answered ${response.status}`);
    return whole || answer === undefined ? parsed.data : answer;
  }

  private sign(base: string): string {
    return createHmac('sha256', this.config.shopee.partnerKey).update(base).digest('hex');
  }

  /** Shopee refuses a timestamp more than 5 minutes off. */
  private timestamp(): number {
    return Math.floor(this.clock.now().getTime() / 1000);
  }
}
