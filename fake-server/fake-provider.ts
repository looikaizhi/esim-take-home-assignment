import { randomBytes, randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { webhooks, type FakeSale } from './provider-webhooks.js';
import { ByHandMistake, byHandAnswer, oneOf } from './by-hand.js';

/**
 * How the next order/create call misbehaves. Each is used once, in order; without one, a call is
 * accepted and its eSIM is notified shortly after.
 */
export type Misbehaviour =
  | 'notify-first' // the webhook arrives before the create answer
  | 'accept-then-time-out' // sold, but the answer comes too late
  | 'time-out-then-4010' // sold, the answer comes too late, and the same key then gets 4010
  | 'fail-then-succeed' // a failure webhook, then a success webhook, for the same key
  | 'notify-three-times'
  | 'never-notify'
  | { reply: { code: string; subCode?: string } } // nothing sold
  | { httpStatus: number }; // nothing sold

export interface FakeProviderOptions {
  accountId: string;
  secret: string;
  /** Where to send webhooks. Can be set after the start. */
  callbackUrl: string;
  port?: number;
  notifyAfterMs?: number;
  /** For tests: runs once a key has sold, again too, before the answer or webhook; the answer waits for it. */
  afterSale?: () => Promise<void>;
  /** For tests: runs once an order lookup is read, before its answer; the answer waits for it. */
  beforeLookupReply?: (channelOrderNo: string) => Promise<void>;
  /** How long a late answer takes. */
  lateAfterMs?: number;
  /** Optional local simulator hooks. Raw webhook bodies stay in the fake process. */
  nextBehaviour?: (request: FakeProvider['createCalls'][number]) => Misbehaviour | undefined;
  onCreateAnswer?: (key: string, answer: object, delay?: number) => void;
  onDelivery?: (raw: string, status: number | null, acknowledged: boolean) => void;
  onLookup?: (channelOrderNo: string) => void;
}

export interface FakeProvider {
  /** Ends in /openapi, like the real base URL. */
  readonly url: string;
  options: FakeProviderOptions;
  /** eSIMs sold, by idempotency key. */
  readonly sales: Map<string, FakeSale & { status: string }>;
  readonly createCalls: { idempotencyKey: string; channelOrderNo: string; productCode: string }[];
  readonly stats: { tokens: number; productPages: number };
  misbehave(...next: Misbehaviour[]): void;
  /** Calls with our current token get 2003 (expired) or 2004 (unknown), until a new token. */
  expireToken(code?: '2003' | '2004'): void;
  /** Token requests answer this late. */
  slowTokens(ms: number): void;
  /** This page of the product list answers with a server error. */
  failProductPage(pageNum: number): void;
  /** Changes an order's status and sends the order-status webhook. */
  setOrderStatus(iccid: string, status: string): Promise<void>;
  install(sale: FakeSale): Promise<void>;
  resend(sale: FakeSale, kind: 'success' | 'exact' | 'stale' | 'failure'): Promise<void>;
  /** Waits for every webhook sent or still to be sent. */
  settled(): Promise<void>;
  close(): Promise<void>;
}

const products = () =>
  JSON.parse(readFileSync('data/provider-products.json', 'utf8')).data.list.map(
    (product: { productCode: string }) => ({
      // Fields the real list has and the assignment's file does not.
      ...product,
      cardType: product.productCode.includes('-K7-') ? 'K7' : 'AB2',
      periodType: 0,
      limitSpeed: '384Kbps',
      mccList: ['460'],
      lastModifiedTime: '2025-08-27T09:00:00Z',
    }),
  );

/** The eSIM provider of docs/provider-api.md, in one small process, for running without an account. */
export async function startFakeProvider(options: FakeProviderOptions): Promise<FakeProvider> {
  const catalogue: { productCode: string }[] = products();
  const sales = new Map<string, FakeSale & { status: string }>();
  const createCalls: FakeProvider['createCalls'] = [];
  const stats = { tokens: 0, productPages: 0 };
  const queue: Misbehaviour[] = [];
  const refuseNextWith4010 = new Set<string>();
  const pending = new Set<Promise<void>>();
  const installed = new Set<string>();
  const timers = new Set<NodeJS.Timeout>();
  let token: string | null = null;
  let staleToken: { value: string; code: string } | null = null;
  let tokenDelayMs = 0;
  let failingPage: number | null = null;

  const ok = (data: unknown = {}) => ({ code: '0000', msg: 'success', data });
  const refuse = (subCode: string) => ({ code: '5000', msg: 'Business processing failed', subCode });

  function later(ms: number, run: () => void): void {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timers.add(timer);
  }

  /** Sends a webhook, as the provider does: again until it gets success, a few times. */
  function send(raw: string, afterMs = 0): Promise<void> {
    const delivery = (async () => {
      await new Promise<void>((resolve) => later(afterMs, resolve));
      for (let attempt = 0; attempt < 5; attempt++) {
        const answer = await fetch(options.callbackUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: raw,
        }).catch(() => null);
        const acknowledged = (await answer?.text().catch(() => null)) === '{"code":"0000","msg":"success"}';
        options.onDelivery?.(raw, answer?.status ?? null, acknowledged);
        if (acknowledged) return;
        await new Promise<void>((resolve) => later(500, resolve));
      }
    })();
    pending.add(delivery);
    void delivery.finally(() => pending.delete(delivery));
    return delivery;
  }

  function sell(idempotencyKey: string, channelOrderNo: string, productCode: string) {
    const sold = sales.get(idempotencyKey);
    if (sold) return sold;
    const n = String(sales.size + 1).padStart(6, '0');
    const sale = {
      idempotencyKey,
      channelOrderNo,
      productCode,
      orderNo: `PV2026${randomBytes(4).toString('hex').toUpperCase()}${n}`,
      // Like the order number, not used again after a restart: the system's database remembers it.
      iccid: `899725${randomInt(1e12).toString().padStart(13, '0')}`,
      lpa: `LPA:1$rsp.fake-provider.example$${randomBytes(16).toString('hex').toUpperCase()}`,
      status: 'NOTACTIVE',
    };
    sales.set(idempotencyKey, sale);
    return sale;
  }

  async function create(body: Record<string, string>, respond: (answer: object, afterMs?: number) => void) {
    const { idempotencyKey = '', channelOrderNo = '', productCode = '' } = body;
    const request = { idempotencyKey, channelOrderNo, productCode };
    createCalls.push(request);
    const reply = (result: object, delay?: number) => {
      options.onCreateAnswer?.(idempotencyKey, result, delay);
      respond(result, delay);
    };
    if (refuseNextWith4010.delete(idempotencyKey)) return reply(refuse('4010'));
    const misbehaviour = queue.shift() ?? options.nextBehaviour?.(request);
    if (misbehaviour && typeof misbehaviour === 'object') {
      return 'reply' in misbehaviour ? reply(misbehaviour.reply) : reply({ httpStatus: misbehaviour.httpStatus });
    }
    if (!catalogue.some((product) => product.productCode === productCode)) return reply(refuse('4001'));

    const sale = sell(idempotencyKey, channelOrderNo, productCode);
    if (options.afterSale) await options.afterSale();
    const accepted = ok({ orderNo: sale.orderNo });
    const notifyAfter = options.notifyAfterMs ?? 0;
    switch (misbehaviour) {
      case 'notify-first':
        await send(webhooks.issued(sale, options.secret));
        return reply(accepted);
      case 'accept-then-time-out':
        void send(webhooks.issued(sale, options.secret), notifyAfter);
        return reply(accepted, options.lateAfterMs ?? 15_000);
      case 'time-out-then-4010':
        refuseNextWith4010.add(idempotencyKey);
        return reply(accepted, options.lateAfterMs ?? 15_000);
      case 'fail-then-succeed':
        reply(accepted);
        await send(webhooks.failed(idempotencyKey, '5044', options.secret), notifyAfter);
        void send(webhooks.issued(sale, options.secret));
        return;
      case 'notify-three-times':
        reply(accepted);
        for (const timestamp of ['2026-01-15T04:00:05Z', '2026-01-15T04:00:35Z', '2026-01-15T04:01:05Z']) {
          await send(webhooks.issued(sale, options.secret, timestamp), notifyAfter);
        }
        return;
      case 'never-notify':
        return reply(accepted);
      default:
        reply(accepted);
        void send(webhooks.issued(sale, options.secret), notifyAfter);
    }
  }

  function orderInfo(sale: FakeSale & { status: string }) {
    return {
      orderNo: sale.orderNo,
      channelOrderNo: sale.channelOrderNo,
      productCode: sale.productCode,
      orderStatus: sale.status,
      profileStatus: sale.status === 'NOTACTIVE' && !installed.has(sale.iccid) ? 'nodownload' : 'activated',
      latestActivationTime: '2026-03-16T04:00:03Z',
      qrCode: sale.lpa,
      cardInfo: { iccid: sale.iccid, imsi: `26003661512${sale.iccid.slice(-4)}`, msisdn: `83738${sale.iccid.slice(-4)}` },
    };
  }

  /**
   * Not the provider's: what the provider or a buyer's phone does, asked for by hand to try the
   * system. GET /fake/esims lists what was sold, without the codes.
   */
  async function byHand(method: string, path: string, body: Record<string, unknown>): Promise<object> {
    if (method === 'GET' && path === '/fake/esims') {
      return { esims: [...sales.values()].map(({ iccid, orderNo, channelOrderNo, productCode, status }) => ({ iccid, orderNo, channelOrderNo, productCode, status })) };
    }
    if (method === 'POST' && path === '/fake/next-purchases') {
      const next = body.misbehave;
      if (!Array.isArray(next) || next.length === 0) throw new ByHandMistake('misbehave must be a list, such as ["accept-then-time-out"] or ["low-balance"]');
      queue.push(...next.map(misbehaviourOf));
      return { queued: queue.length };
    }
    const [, iccid] = /^\/fake\/esims\/([^/]+)\/status$/.exec(path) ?? [];
    if (method === 'POST' && iccid) {
      if (![...sales.values()].some((sale) => sale.iccid === iccid)) throw new ByHandMistake(`No eSIM ${iccid} was sold`);
      const status = oneOf(body, 'status', ORDER_STATUSES);
      await setOrderStatus(iccid, status);
      return { iccid, status };
    }
    throw new ByHandMistake(`Unknown path ${method} ${path}`);
  }

  async function handle(path: string, body: Record<string, unknown>, authorization: string | undefined, reply: (answer: object, afterMs?: number) => void) {
    if (path === '/oauth/token') {
      if (body.accountId !== options.accountId || body.secret !== options.secret) return reply({ code: '2001', msg: 'No permission' });
      stats.tokens++;
      token = randomBytes(16).toString('hex');
      return reply(ok({ accessToken: token, expires: 86_400 }), tokenDelayMs);
    }
    if (staleToken && authorization === `Bearer ${staleToken.value}`) return reply({ code: staleToken.code, msg: 'Token refused' });
    if (!token || authorization !== `Bearer ${token}`) return reply({ code: '2004', msg: 'Token unknown' });

    switch (path) {
      case '/eSIMApi/v2/products/list': {
        const pageNum = Number(body.pageNum);
        const pageSize = Number(body.pageSize);
        if (!(pageNum >= 1) || !(pageSize >= 1 && pageSize <= 100)) return reply({ code: '1004', msg: 'Pagination error' });
        if (pageNum === failingPage) return reply({ httpStatus: 500 });
        stats.productPages++;
        const list = catalogue.slice((pageNum - 1) * pageSize, pageNum * pageSize);
        return reply(ok({ total: catalogue.length, list }));
      }
      case '/eSIMApi/v2/order/create':
        return create(body as Record<string, string>, reply);
      case '/eSIMApi/v2/order/orders': {
        const found = [...sales.values()].filter(
          (s) => s.channelOrderNo === body.channelOrderNo || s.orderNo === body.orderNo || s.iccid === body.iccid,
        );
        const snapshot = found.map(orderInfo);
        for (const sale of found) options.onLookup?.(sale.channelOrderNo);
        if (options.beforeLookupReply) await options.beforeLookupReply(String(body.channelOrderNo));
        return reply(ok({ list: snapshot }));
      }
      case '/eSIMApi/v2/order/terminate': {
        const sale = [...sales.values()].find((s) => s.orderNo === body.orderNo && s.iccid === body.iccid);
        if (!sale) return reply(refuse('5001'));
        if (!sale.productCode.includes('-K7-')) return reply(refuse('6001'));
        if (!['INUSE', 'USED'].includes(sale.status)) return reply(refuse('5003'));
        void setOrderStatus(sale.iccid, 'TERMINATION');
        return reply(ok());
      }
      default:
        return reply({ code: '1003', msg: `Unknown endpoint ${path}` });
    }
  }

  async function setOrderStatus(iccid: string, status: string): Promise<void> {
    const sale = [...sales.values()].find((s) => s.iccid === iccid);
    if (!sale) throw new Error(`The fake provider sold no eSIM ${iccid}`);
    sale.status = status;
    // A lookup earlier in the same second must not make this change look stale.
    await send(webhooks.orderStatus([sale], status, new Date().toISOString(), options.secret));
  }

  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const reply = (answer: object, afterMs = 0) =>
        later(afterMs, () => {
          if (response.destroyed) return;
          if ('httpStatus' in answer) {
            response.writeHead(answer.httpStatus as number).end('Provider error');
            return;
          }
          response.writeHead(200, { 'content-type': 'application/json;charset=UTF-8' }).end(JSON.stringify(answer));
        });
      const text = Buffer.concat(chunks).toString('utf8') || '{}';
      const path = (request.url ?? '').replace(/^\/openapi/, '');
      if (path.startsWith('/fake/')) {
        const json = (() => {
          try {
            return JSON.parse(text) as unknown;
          } catch {
            return null;
          }
        })();
        byHandAnswer(json, (fields) => byHand(request.method ?? 'GET', path, fields)).then(
          (answer) => {
            const status = 'status' in answer && typeof answer.status === 'number' ? answer.status : 200;
            response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(status === 200 ? answer : (answer as { body: unknown }).body));
          },
          () => response.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Fake provider failed' })),
        );
        return;
      }
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(text);
      } catch {
        return reply({ code: '1003', msg: 'Body is not JSON' });
      }
      handle(path, body, request.headers.authorization, reply).catch(() => reply({ httpStatus: 500 }));
    });
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}/openapi`,
    options,
    sales,
    createCalls,
    stats,
    misbehave: (...next) => void queue.push(...next),
    expireToken: (code = '2003') => {
      if (token) staleToken = { value: token, code };
      token = null;
    },
    failProductPage: (pageNum) => {
      failingPage = pageNum;
    },
    slowTokens: (ms) => {
      tokenDelayMs = ms;
    },
    setOrderStatus,
    install(sale) {
      installed.add(sale.iccid);
      return send(webhooks.profile(sale, 'Enabled', new Date().toISOString(), options.secret));
    },
    resend(sale, kind) {
      if (kind === 'failure') return send(webhooks.failed(sale.idempotencyKey, '5044', options.secret));
      if (kind === 'stale') return send(webhooks.orderStatus([sale], 'NOTACTIVE', '2025-01-01T00:00:00Z', options.secret));
      return send(webhooks.issued(sale, options.secret, kind === 'exact' ? undefined : new Date().toISOString()));
    },
    async settled() {
      while (pending.size > 0) await Promise.all(pending);
    },
    async close() {
      for (const timer of timers) clearTimeout(timer);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** The order statuses an eSIM goes through, as the provider names them. */
const ORDER_STATUSES = ['NOTACTIVE', 'INUSE', 'USED', 'TERMINATION'] as const;
const NAMED: readonly Misbehaviour[] = ['notify-first', 'accept-then-time-out', 'time-out-then-4010', 'fail-then-succeed', 'notify-three-times', 'never-notify'];
/** Refusals by name, as the provider gives them: nothing sold. */
const REFUSALS: Record<string, Misbehaviour> = {
  'low-balance': { reply: { code: '5000', subCode: '4010' } },
  'no-card': { reply: { code: '5000', subCode: '5044' } },
  'not-on-sale': { reply: { code: '5000', subCode: '4013' } },
};

/** A misbehaviour as a person writes it: its name, a refusal's name, or { "httpStatus": 500 }. */
export function misbehaviourOf(value: unknown): Misbehaviour {
  if (typeof value === 'string' && NAMED.includes(value as Misbehaviour)) return value as Misbehaviour;
  if (typeof value === 'string' && Object.hasOwn(REFUSALS, value)) return REFUSALS[value]!;
  const status = (value as { httpStatus?: unknown } | null)?.httpStatus;
  if (Number.isInteger(status) && (status as number) >= 400 && (status as number) <= 599) return { httpStatus: status as number };
  throw new ByHandMistake(`Each of misbehave must be one of ${[...NAMED, ...Object.keys(REFUSALS)].join(', ')}, or { "httpStatus": 500 } (400 to 599)`);
}
