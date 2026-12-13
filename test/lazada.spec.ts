import { createHmac } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakeLazada, LazadaTransaction } from '../fake-server/fake-lazada.js';
import type { TodoEntry } from '../src/admin/api.js';
import { LazadaApi, LazadaUnreachable, lazadaSign } from '../src/channels/lazada/lazada-api.js';
import { financeWindows, LazadaMarketplace } from '../src/channels/lazada/lazada-marketplace.js';
import { OrderIntake } from '../src/orders/order-intake.js';
import { PricePublishJob } from '../src/pricing/price-publish-job.js';
import { Secrets } from '../src/shared/secrets.js';
import { logIn } from './support/admin.js';
import { lazadaAppKey, lazadaAppSecret } from './support/app.js';
import { china, seedChina } from './support/catalogue.js';
import { useTestDatabase } from './support/database.js';
import { FakeProvider } from './support/fake-provider.js';
import { cardsOf, MINUTE } from './support/flow.js';
import { assertInvariants } from './support/invariants.js';
import { fakeLazada, LZ1, malaysianDay, startWithLazada, type LazadaApp } from './support/lazada.js';

const db = useTestDatabase();
let provider: FakeProvider;
let lazada: FakeLazada;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

beforeEach(async () => {
  provider = new FakeProvider();
  await seedChina(db);
  lazada = await fakeLazada(db);
});
afterEach(() => assertInvariants(db, provider));

async function connected() {
  const app = await startWithLazada(db, provider, lazada);
  await app.authorize();
  return app;
}
const now = (app: LazadaApp) => app.clock.now().getTime();
/** A buyer orders, and Lazada pushes it to us. */
async function ordered(app: LazadaApp, orderId: string, lines: { sku: string; quantity: number; price?: number }[]) {
  lazada.placeOrder(LZ1, { order_id: orderId, time: now(app), lines });
  expect(await lazada.push(LZ1, orderId)).toBe(200);
  await app.marketplaceEvents();
}
/** Something changes in Lazada a minute later, and Lazada pushes it: a trade order message, or a reverse order one. */
async function changes(app: LazadaApp, orderId: string, change: () => void, messageType = 0) {
  app.clock.advance(MINUTE);
  change();
  await lazada.push(LZ1, orderId, messageType);
  await app.marketplaceEvents();
}
async function bringEsims(app: LazadaApp) {
  await app.purchases();
  for (const key of provider.sales.keys()) await app.notify(provider.issuedWebhook(key));
  await app.deliveries();
}
const statuses = async () => (await cardsOf(db)).map((c) => c.status);
/** Logged in afresh: these tests move the clock past the 12 hours a session lasts. */
const todo = async (app: LazadaApp): Promise<TodoEntry[]> => (await (await logIn(app.app)).get('todo').expect(200)).body;
const orderOf = (externalOrderId: string) => db.order.findFirstOrThrow({ where: { externalOrderId, shop: { code: 'LZ1' } }, include: { items: true } });
/** Lazada's id of the order's n-th order item. */
const lineOf = (orderId: string, n = 0) => lazada.sellers.get(LZ1)!.orders.get(orderId)!.items[n]!.order_item_id;
/** Each refund saved, by its id: a reverse order line's, or an item's once Lazada refunded it. */
const refundsSaid = async () =>
  (await db.refundCase.findMany()).map((r) => [r.externalRefundId, r.status, r.buyerRefundMyr?.toFixed(2)]).sort(([a], [b]) => (a! < b! ? -1 : 1));

describe("Lazada's request signature", () => {
  it("is the one in Lazada's own example", () => {
    const params = { access_token: 'test', app_key: '123456', order_id: '1234', sign_method: 'sha256', timestamp: '1517820392000' };
    expect(lazadaSign('helloworld', '/order/get', params)).toBe('4190D32361CFB9581350222F345CB77F3B19F0E31D162316848A2C1FFD5FAB4A');
  });
});

describe('connecting a Lazada shop', () => {
  it("goes through Lazada's authorization, and keeps the shop's tokens encrypted", async () => {
    const app = await startWithLazada(db, provider, lazada);
    expect((await todo(app)).map((e) => [e.title, e.detail])).toEqual([
      ['A Lazada shop needs authorization', 'Lazada MY shop: no order is read, and no price sent, until its seller authorizes us'],
    ]);

    expect(await app.authorize()).toMatchObject({ status: 302, location: '/admin/#/todo' });

    const shop = await db.shop.findUniqueOrThrow({ where: { code: 'LZ1' }, include: { credential: true } });
    const credential = shop.credential!;
    const token = app.app.get(Secrets).decrypt(credential.accessTokenEnc, credential.keyVersion);
    expect(token).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.stringify(credential)).not.toContain(token);
    expect([shop.externalShopId, credential.status]).toEqual([LZ1, 'ACTIVE']);
    expect(credential.accessExpiresAt).toEqual(new Date(now(app) + 10 * DAY));
    // The refresh token lasts 50 days, and a refresh does not extend it: then the seller authorizes us again.
    expect(credential.authExpiresAt).toEqual(credential.refreshExpiresAt);
    expect(credential.refreshExpiresAt.getTime() - now(app)).toBeGreaterThan(50 * DAY - MINUTE);
    expect(await todo(app)).toEqual([]);
  });

  it('refuses a link that is not ours, and another Lazada shop than the one it is', async () => {
    const app = await startWithLazada(db, provider, lazada);
    const forged = await request(app.app.getHttpServer()).get(`/admin/lazada/authorized?code=${lazada.authorize(LZ1)}&state=${(await app.shop('LZ1')).id}.9999999999999.x`);
    expect([forged.status, forged.text]).toEqual([400, expect.stringContaining('not ours')]);

    await app.authorize();
    lazada.addSeller('200002', 'Someone else');
    const other = await app.authorize('200002');

    expect([other.status, other.text]).toEqual([400, expect.stringContaining('Lazada MY shop is another Lazada shop')]);
    expect((await app.shop('LZ1')).externalShopId).toBe(LZ1);
  });

  it('refreshes a token before it ends, and when Lazada refuses it', async () => {
    const app = await connected();
    await app.polls();
    expect(lazada.stats.refreshes).toBe(0);

    app.clock.advance(10 * DAY - 4 * MINUTE); // less than 5 minutes left
    await app.polls();
    expect(lazada.stats.refreshes).toBe(1);
    lazada.refuseAccessTokens();
    app.clock.advance(10 * MINUTE);
    await app.polls();

    expect(lazada.stats.refreshes).toBe(2);
    expect((await app.shop('LZ1')).lastPolledAt).toEqual(app.clock.now());
  });

  it('needs authorization again when Lazada refuses the refresh token, and stops calling meanwhile', async () => {
    const app = await connected();
    lazada.refuseRefreshTokens();
    app.clock.advance(10 * DAY);

    await app.polls();
    const callsSince = lazada.stats.calls.length;
    app.clock.advance(HOUR);
    await app.polls();

    expect(lazada.stats.calls.length).toBe(callsSince);
    expect((await db.shopCredential.findFirstOrThrow()).status).toBe('NEEDS_REAUTH');
    expect((await todo(app)).map((e) => [e.urgency, e.title])).toEqual([['buyer', 'A Lazada shop needs authorization']]);
    await app.authorize();
    expect(await todo(app)).toEqual([]);
  });

  it('stays connected when Lazada is down while it refreshes, and refreshes once it is back', async () => {
    const app = await connected();
    lazada.failRefreshes(1);
    app.clock.advance(10 * DAY);

    await app.polls();
    expect((await db.shopCredential.findFirstOrThrow()).status).toBe('ACTIVE');
    app.clock.advance(MINUTE);
    await app.polls();

    expect((await app.shop('LZ1')).lastPolledAt).toEqual(app.clock.now());
  });

  it('is on the to-do list 7 days before its refresh token ends', async () => {
    const app = await connected();
    app.clock.advance(42 * DAY);
    await app.polls();
    expect(await todo(app)).toEqual([]);

    app.clock.advance(DAY + HOUR);
    await app.polls();

    expect((await todo(app)).map((e) => [e.urgency, e.title, e.action])).toEqual([
      ['other', 'Lazada authorization ends soon', { kind: 'authorize-shop', shopId: (await app.shop('LZ1')).id }],
    ]);
  });
});

describe('a Lazada order', () => {
  it('comes with a signed push, answered with 200 at once and read afterwards; each unit is a line', async () => {
    const app = await connected();
    lazada.placeOrder(LZ1, {
      order_id: '400100200300',
      time: now(app),
      lines: [
        { sku: 'LZ1-CN-DAY-1GB-03D', quantity: 2, price: 14.88 },
        { sku: 'LZ1-CN-DAY-1GB-04D', quantity: 1, price: 17.28 },
      ],
    });
    const forged = await fetch(lazada.options.callbackUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'f'.repeat(64) },
      body: JSON.stringify({ seller_id: LZ1, message_type: 0, data: { trade_order_id: '400100200300' } }),
    });
    expect(forged.status).toBe(401);
    expect(await db.inboundEvent.count()).toBe(0);

    const body = JSON.stringify({ seller_id: LZ1, message_type: 0, data: { order_status: 'pending', trade_order_id: '400100200300' }, timestamp: 1, site: 'lazada_my' });
    const signature = createHmac('sha256', lazadaAppSecret).update(lazadaAppKey + body).digest('hex');
    const answer = await fetch(lazada.options.callbackUrl, { method: 'POST', headers: { 'content-type': 'application/json', authorization: signature }, body });

    expect([answer.status, await answer.text()]).toEqual([200, '']);
    // Sent again, as Lazada does when it is not sure we had it: stored once.
    const again = await fetch(lazada.options.callbackUrl, { method: 'POST', headers: { 'content-type': 'application/json', authorization: signature }, body });
    expect(again.status).toBe(200);
    expect([await db.inboundEvent.count(), lazada.stats.calls.filter((c) => c.path.startsWith('/order'))]).toEqual([1, []]);
    await app.marketplaceEvents();
    await bringEsims(app);

    const order = await orderOf('400100200300');
    expect(order).toMatchObject({ channelStatus: 'pending', buyerRegion: 'Selangor', paidAt: app.clock.now(), placedAt: app.clock.now() });
    expect(order.buyerPaidMyr!.toFixed(2)).toBe('47.04');
    expect(order.items.map((i) => [i.sellerSku, i.quantity, i.unitPriceMyr.toFixed(2)]).sort()).toEqual([
      ['LZ1-CN-DAY-1GB-03D', 1, '14.88'],
      ['LZ1-CN-DAY-1GB-03D', 1, '14.88'],
      ['LZ1-CN-DAY-1GB-04D', 1, '17.28'],
    ]);
    expect(provider.calls.map((c) => c.productCode).sort()).toEqual([china.dayPass1Gb3Days, china.dayPass1Gb3Days, china.dayPass1Gb4Days].sort());
    expect(await statuses()).toEqual(['DELIVERED', 'DELIVERED', 'DELIVERED']);
  });

  it("answers, and ignores, a push of a seller that is not ours or of a message it does not use", async () => {
    await connected();
    const send = (message: object) => {
      const body = JSON.stringify(message);
      const authorization = createHmac('sha256', lazadaAppSecret).update(lazadaAppKey + body).digest('hex');
      return fetch(lazada.options.callbackUrl, { method: 'POST', headers: { 'content-type': 'application/json', authorization }, body });
    };

    expect((await send({ seller_id: '999', message_type: 0, data: { trade_order_id: '1' } })).status).toBe(200);
    expect((await send({ seller_id: 'null', message_type: 8, data: { app_key: lazadaAppKey, auth_expiry_time: 1, seller_id: LZ1 } })).status).toBe(200);

    expect(await db.inboundEvent.count()).toBe(0);
  });

  it('is found by polling, and so is one whose only change is a reverse order', async () => {
    const app = await connected();
    lazada.placeOrder(LZ1, { order_id: '400100200300', time: now(app) - MINUTE, lines: [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 1 }] });
    await app.polls();
    expect(await db.order.count()).toBe(1);
    await bringEsims(app);

    app.clock.advance(20 * MINUTE);
    lazada.putReverse(LZ1, {
      reverse_order_id: 'RV1',
      trade_order_id: '400100200300',
      request_type: 'ONLY_REFUND',
      time: now(app),
      lines: [{ reverse_order_line_id: 'RL1', trade_order_line_id: lineOf('400100200300'), reverse_status: 'REFUND_INIT', refund_amount: 1488 }],
    });
    await app.polls();

    expect((await db.refundCase.findMany()).map((r) => [r.externalRefundId, r.status, r.reason, r.buyerRefundMyr?.toFixed(2)])).toEqual([
      ['RL1', 'REQUESTED', 'Change of mind', '14.88'],
    ]);
  });

  it('is cancelled before shipping, without a reverse order: every card is refunded, and Lazada pays nothing', async () => {
    const app = await connected();
    await ordered(app, '400100200300', [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 2, price: 14.88 }]);
    await app.purchases();
    await changes(app, '400100200300', () => lazada.updateItems(LZ1, '400100200300', now(app), 'canceled'));
    for (const key of provider.sales.keys()) await app.notify(provider.issuedWebhook(key));
    await app.settlements();

    const order = await orderOf('400100200300');
    expect([order.cancelledAt, order.settledAt, order.channelStatus]).toEqual([app.clock.now(), app.clock.now(), 'canceled']);
    expect(await statuses()).toEqual(['REFUNDED', 'REFUNDED']);
    // Bought before the cancellation: 2 x 2.48 x 4.00 lost, until the provider gives it back.
    expect(provider.calls).toHaveLength(2);
    expect((await db.financeEntry.findMany()).map((e) => `${e.label} ${e.amountMyr.toFixed(2)}`)).toEqual(['eSIM cost -9.92', 'eSIM cost -9.92']);
    expect((await app.profits.of(order.id))!.profitMyr).toBe('-19.84');
  });
});

describe('reading Lazada', () => {
  const ORDER = '400100200300';
  const day = (text: string) => Date.parse(text);

  it('waits for an order whose items Lazada first leaves out, and buys it once they come', async () => {
    const app = await connected();
    lazada.placeOrder(LZ1, { order_id: ORDER, time: now(app), lines: [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 1, price: 14.88 }] });
    const items = lazada.sellers.get(LZ1)!.orders.get(ORDER)!.items;
    const left = items.splice(0);
    await lazada.push(LZ1, ORDER);
    await app.marketplaceEvents();
    expect(await db.order.count()).toBe(0); // not kept as paid for nothing

    items.push(...left);
    app.clock.advance(MINUTE);
    await app.marketplaceEvents();
    await bringEsims(app);

    expect([provider.calls.length, await statuses(), (await orderOf(ORDER)).reviewNote]).toEqual([1, ['DELIVERED'], null]);
    expect((await db.financeEntry.findMany()).map((e) => `${e.label} ${e.amountMyr.toFixed(2)}`)).toEqual(['eSIM cost -9.92']);
  });

  it.each([
    ['none', 0, 0],
    ['exactly a page of 100', 100, 0],
    ['a page and one', 101, 0],
    ['a few reverse orders', 0, 3],
    ['reverse orders filling exactly a page of 10', 0, 10],
    ['reverse orders filling a page and one', 0, 11],
  ])('finds every order changed when there are %s', async (_, orders, reverses) => {
    const app = await connected();
    const at = now(app) - 30 * MINUTE;
    const ids = Array.from({ length: orders + reverses }, (_, i) => String(500100200300 + i));
    ids.forEach((order_id, i) => {
      // An order changed itself, or only a reverse order of it, its own change being older.
      const changedItself = i < orders;
      lazada.placeOrder(LZ1, { order_id, time: changedItself ? at : at - 60 * MINUTE, lines: [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 1, price: 14.88 }] });
      if (!changedItself) {
        lazada.putReverse(LZ1, {
          reverse_order_id: `RV${String(i).padStart(3, '0')}`,
          trade_order_id: order_id,
          request_type: 'ONLY_REFUND',
          time: at,
          lines: [{ reverse_order_line_id: `RL${i}`, trade_order_line_id: lineOf(order_id), reverse_status: 'REFUND_INIT', refund_amount: 1488 }],
        });
      }
    });

    const found = await app.app.get(LazadaMarketplace).listUpdatedOrders(await app.shop('LZ1'), new Date(at - MINUTE), new Date(now(app) - MINUTE));

    expect([...found].sort()).toEqual(ids);
  });

  it('finds every order changed, even when the list gets shorter while its pages are read', async () => {
    const app = await connected();
    const at = now(app) - 30 * MINUTE;
    const older = Array.from({ length: 101 }, (_, i) => String(500100200300 + i));
    for (const order_id of older) lazada.placeOrder(LZ1, { order_id, time: at, lines: [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 1, price: 14.88 }] });
    const api = app.app.get(LazadaApi);
    const call = api.call.bind(api);
    let pages = 0;
    vi.spyOn(api, 'call').mockImplementation(async (...args) => {
      const answer = await call(...args);
      // After the first page, the first order changes, and leaves the time asked about: the rest move up by one.
      if (args[1] === '/orders/get' && ++pages === 1) lazada.updateItems(LZ1, older[0]!, now(app) + MINUTE, 'delivered');
      return answer;
    });

    const found = await app.app.get(LazadaMarketplace).listUpdatedOrders(await app.shop('LZ1'), new Date(at - MINUTE), new Date(now(app) - MINUTE));

    expect(older.filter((id) => !found.includes(id))).toEqual([]);
    expect(pages).toBe(4); // read twice: 100 and 1, then 100 and none
  });

  it.each([
    ['from a day to a later one', '2026-01-01T18:00:00+08:00', '2026-06-30T08:00:00+08:00', [['2026-01-01', '2026-06-29'], ['2026-06-30', '2026-06-30']]],
    ['at midnight, Malaysian time', '2026-01-01T00:00:00+08:00', '2026-06-30T00:00:00+08:00', [['2026-01-01', '2026-06-29'], ['2026-06-30', '2026-06-30']]],
    ['on the same day, from before 08:00 in Malaysia, which is the day before in UTC', '2026-01-01T07:00:00+08:00', '2026-01-01T23:59:00+08:00', [['2026-01-01', '2026-01-01']]],
    ['in exactly 180 dates', '2026-01-01T12:00:00+08:00', '2026-06-29T01:00:00+08:00', [['2026-01-01', '2026-06-29']]],
  ])('reads money in parts of at most 180 Malaysian dates, each date once: %s', (_, from, to, parts) => {
    expect(financeWindows(day(from), day(to))).toEqual(parts);
  });

  it('settles an order older than 180 days with the money of today too, at any hour', async () => {
    const app = await connected();
    await ordered(app, ORDER, [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 1, price: 14.88 }]);
    await bringEsims(app);
    const reading = day('2026-06-30T08:00:00+08:00'); // before the hour of the day the order was made
    lazada.sellers.get(LZ1)!.orders.get(ORDER)!.items[0]!.created_at = '2026-01-01T18:00:00+08:00';
    lazada.updateItems(LZ1, ORDER, reading, 'delivered');
    app.clock.advance(reading - now(app));
    await app.authorize();
    for (const [transaction_number, amount, transaction_date] of [['Item Price Credit', '14.88', '2026-01-02'], ['Payment Fee', '-0.30', '2026-06-30']] as const) {
      lazada.putTransaction(LZ1, ORDER, { transaction_number, amount, fee_name: transaction_number, transaction_type: transaction_number, paid_status: 'Paid', transaction_date });
    }

    await app.settlements();

    expect((await db.financeEntry.findMany()).map((e) => `${e.label} ${e.amountMyr.toFixed(2)}`).sort()).toEqual([
      'Item Price Credit 14.88',
      'Payment Fee -0.30',
      'eSIM cost -9.92',
    ]);
    expect(await app.profits.of((await orderOf(ORDER)).id)).toMatchObject({ profitMyr: '4.66', estimated: false }); // 14.88 - 0.30 - 9.92
  });

  it('finds every order whose reverse order changed, even when that list gets shorter while it is read', async () => {
    const app = await connected();
    const at = now(app) - 30 * MINUTE;
    const ids = Array.from({ length: 11 }, (_, i) => String(500100200300 + i));
    const reverse = (i: number, time: number) =>
      lazada.putReverse(LZ1, {
        reverse_order_id: `RV${String(i).padStart(2, '0')}`,
        trade_order_id: ids[i]!,
        request_type: 'ONLY_REFUND',
        time,
        lines: [{ reverse_order_line_id: `RL${i}`, trade_order_line_id: lineOf(ids[i]!), reverse_status: 'REFUND_INIT', refund_amount: 1488 }],
      });
    ids.forEach((order_id, i) => {
      lazada.placeOrder(LZ1, { order_id, time: at - 60 * MINUTE, lines: [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 1, price: 14.88 }] });
      reverse(i, at);
    });
    const api = app.app.get(LazadaApi);
    const call = api.call.bind(api);
    let pages = 0;
    vi.spyOn(api, 'call').mockImplementation(async (...args) => {
      const answer = await call(...args);
      // After the first page of 10, the first reverse order changes again, after the time asked about.
      if (args[1] === '/reverse/getreverseordersforseller' && ++pages === 1) reverse(0, now(app) + MINUTE);
      return answer;
    });

    const found = await app.app.get(LazadaMarketplace).listUpdatedOrders(await app.shop('LZ1'), new Date(at - MINUTE), new Date(now(app) - MINUTE));

    expect(ids.filter((id) => !found.includes(id))).toEqual([]);
  });
});

describe('a cancelled Lazada order', () => {
  it('stays settled when it is read again, with the fee Lazada kept', async () => {
    const app = await connected();
    await ordered(app, '400100200300', [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 1, price: 14.88 }]);
    await app.purchases();
    await changes(app, '400100200300', () => lazada.updateItems(LZ1, '400100200300', now(app), 'canceled'));
    for (const key of provider.sales.keys()) await app.notify(provider.issuedWebhook(key));
    lazada.putTransaction(LZ1, '400100200300', { transaction_number: 'MY1A2B3C-1', amount: '-0.30', fee_name: 'Payment Fee', transaction_type: 'Payment Fee', paid_status: 'Paid', transaction_date: malaysianDay(app.clock.now()) });
    await app.settlements();
    const settledAt = (await orderOf('400100200300')).settledAt;
    const profit = async () => {
      const p = (await app.profits.of((await orderOf('400100200300')).id))!;
      return [p.profitMyr, p.estimated ? 'estimated' : 'settled'];
    };
    expect(await profit()).toEqual(['-10.22', 'settled']); // -0.30 - 2.48 x 4.00

    // Read again by polling and by a push, as Lazada lists it again: nothing has changed.
    app.clock.advance(MINUTE);
    await app.polls();
    await changes(app, '400100200300', () => {});
    app.clock.advance(DAY);
    await app.settlements();

    expect((await orderOf('400100200300')).settledAt).toEqual(settledAt);
    expect(await profit()).toEqual(['-10.22', 'settled']);
    expect(provider.calls).toHaveLength(1);
    expect((await db.financeEntry.findMany()).map((e) => `${e.label} ${e.amountMyr.toFixed(2)}`).sort()).toEqual(['Payment Fee -0.30', 'eSIM cost -9.92']);
  });
});

describe('a Lazada order cancelled, in part or whole, before we read it', () => {
  const ORDER = '400100200300';
  /** Lazada's reverse orders cannot be read while `down()` says so. */
  function reverseOrdersDown(app: LazadaApp, down: () => boolean) {
    const api = app.app.get(LazadaApi);
    const call = api.call.bind(api);
    vi.spyOn(api, 'call').mockImplementation(async (...args) => {
      if (args[1] === '/reverse/getreverseordersforseller' && down()) throw new LazadaUnreachable('Lazada is down');
      return call(...args);
    });
  }
  const bought = () => [...provider.sales.values()].map((sale) => sale.productCode);
  const ledger = async () => (await db.financeEntry.findMany()).map((e) => `${e.label} ${e.amountMyr.toFixed(2)}`).sort();
  /** One 3-day pass at RM 14.88 and one 4-day pass at RM 17.28, the first cancelled already. */
  function oneOfTwoCancelled(app: LazadaApp) {
    lazada.placeOrder(LZ1, {
      order_id: ORDER,
      time: now(app),
      lines: [
        { sku: 'LZ1-CN-DAY-1GB-03D', quantity: 1, price: 14.88 },
        { sku: 'LZ1-CN-DAY-1GB-04D', quantity: 1, price: 17.28 },
      ],
    });
    lazada.updateItems(LZ1, ORDER, now(app), 'canceled', [lineOf(ORDER, 0)]);
  }

  it('buys none of a cancelled item, even while its refund cannot be read: the order waits for it', async () => {
    const app = await connected();
    let down = true;
    reverseOrdersDown(app, () => down);
    oneOfTwoCancelled(app);
    await lazada.push(LZ1, ORDER);
    await app.marketplaceEvents();
    await app.purchases();

    expect([bought(), await db.order.count()]).toEqual([[], 0]);
    expect((await db.inboundEvent.findMany()).map((e) => [e.tries, e.processedAt])).toEqual([[1, null]]); // tried again in a minute

    down = false;
    app.clock.advance(MINUTE);
    await app.marketplaceEvents();
    await bringEsims(app);

    expect(bought()).toEqual([china.dayPass1Gb4Days]);
    expect(await statuses()).toEqual(['CANCELLED', 'DELIVERED']);
    expect(await refundsSaid()).toEqual([[`item-${lineOf(ORDER, 0)}`, 'APPROVED', '14.88']]);
    expect(await ledger()).toEqual(['eSIM cost -11.52']); // 2.88 x 4.00
  });

  it('buys none of a cancelled item when buying starts the moment the order is saved', async () => {
    const app = await connected();
    const intake = app.app.get(OrderIntake);
    const receive = intake.receive.bind(intake);
    vi.spyOn(intake, 'receive').mockImplementation(async (...args) => {
      const received = await receive(...args);
      await app.purchases();
      return received;
    });
    oneOfTwoCancelled(app);
    await lazada.push(LZ1, ORDER);
    await app.marketplaceEvents();
    await bringEsims(app);

    expect(bought()).toEqual([china.dayPass1Gb4Days]);
    expect(await statuses()).toEqual(['CANCELLED', 'DELIVERED']);
    expect(await refundsSaid()).toEqual([[`item-${lineOf(ORDER, 0)}`, 'APPROVED', '14.88']]);
    expect(await ledger()).toEqual(['eSIM cost -11.52']);
  });

  it('is still bought, as a refund that comes too late, when the item is cancelled after the order was saved and its refund cannot be read yet', async () => {
    const app = await connected();
    let down = false;
    reverseOrdersDown(app, () => down);
    oneOfTwoCancelled(app);
    lazada.updateItems(LZ1, ORDER, now(app), 'pending', [lineOf(ORDER, 0)]); // not cancelled yet
    await lazada.push(LZ1, ORDER);
    await app.marketplaceEvents();

    down = true;
    await changes(app, ORDER, () => lazada.updateItems(LZ1, ORDER, now(app), 'canceled', [lineOf(ORDER, 0)]));
    await bringEsims(app);
    expect(bought()).toEqual([china.dayPass1Gb3Days, china.dayPass1Gb4Days]);
    expect((await db.inboundEvent.findMany({ where: { processedAt: null } })).map((e) => e.tries)).toEqual([1]);

    down = false;
    app.clock.advance(MINUTE);
    await app.marketplaceEvents();

    expect(await statuses()).toEqual(['REFUNDED', 'DELIVERED']);
    expect(await refundsSaid()).toEqual([[`item-${lineOf(ORDER, 0)}`, 'APPROVED', '14.88']]);
    expect(await ledger()).toEqual(['eSIM cost -11.52', 'eSIM cost -9.92']);
  });

  it('cancelled after payment, even while its refunds cannot be read: paid, refunded in full, nothing bought, and the fee Lazada kept', async () => {
    const app = await connected();
    reverseOrdersDown(app, () => true);
    const placed = now(app);
    lazada.placeOrder(LZ1, { order_id: ORDER, time: placed, lines: [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 1, price: 14.88 }] });
    app.clock.advance(MINUTE);
    lazada.updateItems(LZ1, ORDER, now(app), 'canceled');
    lazada.putTransaction(LZ1, ORDER, { transaction_number: 'MY1A2B3C-1', amount: '-0.30', fee_name: 'Payment Fee', transaction_type: 'Payment Fee', paid_status: 'Paid', transaction_date: malaysianDay(app.clock.now()) });
    await lazada.push(LZ1, ORDER);
    await app.marketplaceEvents();
    await app.purchases();
    await app.settlements();

    const order = await orderOf(ORDER);
    expect([order.paidAt, order.cancelledAt, order.buyerPaidMyr?.toFixed(2)]).toEqual([new Date(placed), app.clock.now(), '14.88']);
    expect([bought(), await statuses()]).toEqual([[], ['CANCELLED']]);
    expect(await refundsSaid()).toEqual([['CANCEL', 'APPROVED', '14.88']]);
    expect(await ledger()).toEqual(['Payment Fee -0.30']);
    expect(order.settledAt).not.toBeNull();
    const { total } = await app.reports.build(malaysianDay(new Date(placed)), malaysianDay(new Date(placed)));
    expect([total.cards, total.refundedCards, total.profitMyr, total.estimated]).toEqual([1, 1, '-0.30', false]);
  });

  it('cancelled unpaid when we last read it, and paid before that: refunded in full, nothing bought', async () => {
    const app = await connected();
    const placed = now(app);
    lazada.placeOrder(LZ1, { order_id: ORDER, time: placed, paid: false, lines: [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 1, price: 14.88 }] });
    await lazada.push(LZ1, ORDER);
    await app.marketplaceEvents();
    expect(await statuses()).toEqual([]);

    await changes(app, ORDER, () => {
      for (const item of lazada.sellers.get(LZ1)!.orders.get(ORDER)!.items) item.payment_time = placed + 30_000;
      lazada.updateItems(LZ1, ORDER, now(app), 'canceled');
    });
    await app.purchases();

    expect((await orderOf(ORDER)).paidAt).toEqual(new Date(placed + 30_000));
    expect([bought(), await statuses()]).toEqual([[], ['CANCELLED']]);
    expect(await refundsSaid()).toEqual([['CANCEL', 'APPROVED', '14.88']]);
    expect(await ledger()).toEqual([]);
    const { total } = await app.reports.build(malaysianDay(new Date(placed)), malaysianDay(new Date(placed)));
    expect([total.cards, total.refundedCards, total.profitMyr]).toEqual([1, 1, '0.00']);
  });

  it('cancelled before we read it, to be paid on delivery: it was never paid, so it has no card and no refund', async () => {
    const app = await connected();
    lazada.placeOrder(LZ1, { order_id: ORDER, time: now(app), lines: [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 1, price: 14.88 }] });
    for (const item of lazada.sellers.get(LZ1)!.orders.get(ORDER)!.items) item.payment_time = null;
    lazada.updateItems(LZ1, ORDER, now(app), 'canceled');
    await lazada.push(LZ1, ORDER);
    await app.marketplaceEvents();

    expect((await orderOf(ORDER)).paidAt).toBeNull();
    expect([await statuses(), await db.refundCase.count(), bought(), await ledger()]).toEqual([[], 0, [], []]);
  });
});

describe('Lazada refunds and money', () => {
  const ORDER = '400100200300';
  /** A reverse order of one line, RV1 with RL1 unless said, for the order's first order item unless said. */
  const reverse = (app: LazadaApp, requestType: string, status: string, cents: number, item = 0, id = '1') =>
    lazada.putReverse(LZ1, {
      reverse_order_id: `RV${id}`,
      trade_order_id: ORDER,
      request_type: requestType,
      time: now(app),
      lines: [{ reverse_order_line_id: `RL${id}`, trade_order_line_id: lineOf(ORDER, item), reverse_status: status, refund_amount: cents }],
    });
  let transactionNo = 0;
  const transaction = (app: LazadaApp, fee_name: string, amount: string, paid_status: LazadaTransaction['paid_status'] = 'Paid') =>
    lazada.putTransaction(LZ1, ORDER, { transaction_number: `MY1A2B3C-${++transactionNo}`, amount, fee_name, transaction_type: fee_name, paid_status, transaction_date: malaysianDay(app.clock.now()) });
  /** Lazada's transactions of a sale of RM 14.88, with its 8% commission, and their reversal. */
  const saleAndReversal = (app: LazadaApp) => {
    transaction(app, 'Item Price Credit', '14.88');
    transaction(app, 'Commission', '-1.19');
    transaction(app, 'Reversal Item Price', '-14.88');
    transaction(app, 'Reversal Commission', '1.19');
  };
  async function settlements(app: LazadaApp) {
    app.clock.advance(DAY);
    await app.settlements();
  }
  const ledger = async () =>
    (await db.financeEntry.findMany()).map((e) => `${e.label} ${e.currency} ${e.amount.toFixed(2)} = ${e.amountMyr.toFixed(2)}`).sort((a, b) => a.localeCompare(b));
  const profit = async (app: LazadaApp) => {
    const p = (await app.profits.of((await orderOf(ORDER)).id))!;
    return [p.profitMyr, p.estimated ? 'estimated' : 'settled'];
  };
  const cost = 'eSIM cost USD -2.48 = -9.92';
  const withReversal = (providerRefund: string) => [
    'Commission MYR -1.19 = -1.19',
    cost,
    'Item Price Credit MYR 14.88 = 14.88',
    providerRefund,
    'Reversal Commission MYR 1.19 = 1.19',
    'Reversal Item Price MYR -14.88 = -14.88',
  ];

  it('refunded before use, without a return, the provider returns all: 0.00', async () => {
    const app = await connected();
    await ordered(app, ORDER, [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 1, price: 14.88 }]);
    await bringEsims(app);

    await changes(app, ORDER, () => reverse(app, 'ONLY_REFUND', 'REFUND_INIT', 1488), 10);
    expect(await statuses()).toEqual(['DELIVERED']);
    await changes(app, ORDER, () => reverse(app, 'ONLY_REFUND', 'REFUND_SUCCESS', 1488), 10);
    expect(await statuses()).toEqual(['REFUNDED']);
    await app.providerRefunds.record((await db.refundItem.findFirstOrThrow()).id, '2.48');
    await changes(app, ORDER, () => lazada.updateItems(LZ1, ORDER, now(app), 'returned'));
    saleAndReversal(app);
    await settlements(app);

    expect(await ledger()).toEqual(withReversal('Provider Refund USD 2.48 = 9.92'));
    expect(await profit(app)).toEqual(['0.00', 'settled']);
  });

  it('returned after use, the provider returns USD 1.00: -5.92', async () => {
    const app = await connected();
    await ordered(app, ORDER, [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 1, price: 14.88 }]);
    await bringEsims(app);
    await app.notify(provider.orderStatusWebhook(provider.calls[0]!.idempotencyKey, 'INUSE', '2026-01-15T05:00:00Z'));

    await changes(app, ORDER, () => reverse(app, 'RETURN', 'RTM_INIT', 1488), 10);
    expect(await statuses()).toEqual(['DELIVERED']);
    // The seller has the item back, and refunds: a return to the seller says so in the item's status.
    await changes(app, ORDER, () => {
      reverse(app, 'RETURN', 'RTM_RECEIVE_ITEM', 1488);
      lazada.updateItems(LZ1, ORDER, now(app), 'returned');
    });
    expect(await statuses()).toEqual(['REFUNDED']);
    await app.providerRefunds.record((await db.refundItem.findFirstOrThrow()).id, '1.00');
    saleAndReversal(app);
    await settlements(app);

    expect(await ledger()).toEqual(withReversal('Provider Refund USD 1.00 = 4.00'));
    expect(await profit(app)).toEqual(['-5.92', 'settled']);
  });

  it('1 of 3 cancelled at the buyer’s request, the provider returns all for it: 7.54', async () => {
    const app = await connected();
    await ordered(app, ORDER, [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 3, price: 14.88 }]);
    await bringEsims(app);

    await changes(app, ORDER, () => reverse(app, 'CANCEL', 'CANCEL_INIT', 1488, 1), 10);
    await changes(app, ORDER, () => {
      reverse(app, 'CANCEL', 'CANCEL_SUCCESS', 1488, 1);
      lazada.updateItems(LZ1, ORDER, now(app), 'canceled', [lineOf(ORDER, 1)]);
    });
    expect(await statuses()).toEqual(['DELIVERED', 'DELIVERED', 'DELIVERED']); // which card is for an admin to say
    const refund = await db.refundCase.findFirstOrThrow();
    expect([refund.externalRefundId, refund.status]).toEqual([`item-${lineOf(ORDER, 1)}`, 'APPROVED']); // one refund of the item
    await app.admin.post(`refunds/${refund.id}/confirm`, { cards: [(await cardsOf(db))[1]!.id] }).expect(204);
    await app.providerRefunds.record((await db.refundItem.findFirstOrThrow({ where: { activeUnitId: { not: null } } })).id, '2.48');
    await changes(app, ORDER, () => lazada.updateItems(LZ1, ORDER, now(app), 'delivered', [lineOf(ORDER, 0), lineOf(ORDER, 2)]));
    for (let i = 0; i < 2; i++) {
      transaction(app, 'Item Price Credit', '14.88');
      transaction(app, 'Commission', '-1.19');
    }
    await settlements(app);

    expect(await statuses()).toEqual(['DELIVERED', 'REFUNDED', 'DELIVERED']);
    expect(await db.refundCase.count()).toBe(1); // the cancelled item has its reverse order: nothing more
    expect(provider.calls).toHaveLength(3);
    expect(await ledger()).toEqual([
      'Commission MYR -1.19 = -1.19',
      'Commission MYR -1.19 = -1.19',
      cost,
      cost,
      cost,
      'Item Price Credit MYR 14.88 = 14.88',
      'Item Price Credit MYR 14.88 = 14.88',
      'Provider Refund USD 2.48 = 9.92',
    ]);
    expect(await profit(app)).toEqual(['7.54', 'settled']); // 2 x (14.88 - 1.19) - 3 x 9.92 + 9.92
  });

  it('1 of 3 cancelled, and its card confirmed, before its reverse order is read: the same one refund, 7.54', async () => {
    const app = await connected();
    await ordered(app, ORDER, [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 3, price: 14.88 }]);
    await bringEsims(app);

    // Lazada cancels the item, and an admin says which card it is for.
    await changes(app, ORDER, () => lazada.updateItems(LZ1, ORDER, now(app), 'canceled', [lineOf(ORDER, 1)]));
    expect(await statuses()).toEqual(['DELIVERED', 'DELIVERED', 'DELIVERED']); // which card is for an admin to say
    const cancelled = (await cardsOf(db))[1]!.id;
    await app.admin.post(`refunds/${(await db.refundCase.findFirstOrThrow()).id}/confirm`, { cards: [cancelled] }).expect(204);
    await app.providerRefunds.record((await db.refundItem.findFirstOrThrow({ where: { activeUnitId: { not: null } } })).id, '2.48');
    // The cancellation's reverse order is read only later, twice, and without its amount.
    await changes(app, ORDER, () => reverse(app, 'CANCEL', 'CANCEL_SUCCESS', 0, 1), 10);
    await changes(app, ORDER, () => reverse(app, 'CANCEL', 'CANCEL_SUCCESS', 0, 1), 10);

    const refunds = await db.refundCase.findMany({ include: { items: { where: { activeUnitId: { not: null } } } } });
    expect(refunds.map((r) => [r.externalRefundId, r.status, r.buyerRefundMyr?.toFixed(2), r.items.map((i) => [i.esimUnitId, Boolean(i.pickedAt)])])).toEqual([
      [`item-${lineOf(ORDER, 1)}`, 'APPROVED', '14.88', [[cancelled, true]]],
    ]);
    await changes(app, ORDER, () => lazada.updateItems(LZ1, ORDER, now(app), 'delivered', [lineOf(ORDER, 0), lineOf(ORDER, 2)]));
    for (let i = 0; i < 2; i++) {
      transaction(app, 'Item Price Credit', '14.88');
      transaction(app, 'Commission', '-1.19');
    }
    await settlements(app);

    expect(await statuses()).toEqual(['DELIVERED', 'REFUNDED', 'DELIVERED']);
    expect(provider.calls).toHaveLength(3);
    expect(await ledger()).toEqual([
      'Commission MYR -1.19 = -1.19',
      'Commission MYR -1.19 = -1.19',
      cost,
      cost,
      cost,
      'Item Price Credit MYR 14.88 = 14.88',
      'Item Price Credit MYR 14.88 = 14.88',
      'Provider Refund USD 2.48 = 9.92',
    ]);
    expect(await profit(app)).toEqual(['7.54', 'settled']); // 2 x (14.88 - 1.19) - 3 x 9.92 + 9.92
  });

  it.each([
    { quantity: 2, bought: 1, ledgerRows: [cost] },
    { quantity: 3, bought: 2, ledgerRows: [cost, cost] },
  ])('1 of $quantity cancelled before it is bought, its reverse order read later: $bought bought', async ({ quantity, bought, ledgerRows }) => {
    const app = await connected();
    await ordered(app, ORDER, [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity, price: 14.88 }]);
    await changes(app, ORDER, () => lazada.updateItems(LZ1, ORDER, now(app), 'canceled', [lineOf(ORDER, 0)]));
    await changes(app, ORDER, () => reverse(app, 'CANCEL', 'CANCEL_SUCCESS', 1488, 0), 10);
    await bringEsims(app);

    expect(provider.calls).toHaveLength(bought);
    // Held, not bought, until an admin confirms which card the refund is for.
    expect(await statuses()).toEqual(['QUEUED', ...Array(bought).fill('DELIVERED')]);
    expect((await db.refundCase.findMany()).map((r) => [r.externalRefundId, r.status])).toEqual([[`item-${lineOf(ORDER, 0)}`, 'APPROVED']]);
    expect(await db.refundItem.count({ where: { activeUnitId: { not: null } } })).toBe(1);
    expect(await ledger()).toEqual(ledgerRows);
  });

  it('2 items cancelled one after the other, each with its reverse order read later: two refunds, of two cards', async () => {
    const app = await connected();
    await ordered(app, ORDER, [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 3, price: 14.88 }]);
    await changes(app, ORDER, () => lazada.updateItems(LZ1, ORDER, now(app), 'canceled', [lineOf(ORDER, 0)]));
    await changes(app, ORDER, () => lazada.updateItems(LZ1, ORDER, now(app), 'canceled', [lineOf(ORDER, 1)]));
    await changes(app, ORDER, () => reverse(app, 'CANCEL', 'CANCEL_SUCCESS', 1488, 0, '1'), 10);
    await changes(app, ORDER, () => reverse(app, 'CANCEL', 'CANCEL_SUCCESS', 1488, 1, '2'), 10);
    await bringEsims(app);

    expect(provider.calls).toHaveLength(1);
    expect(await statuses()).toEqual(['QUEUED', 'QUEUED', 'DELIVERED']);
    expect((await refundsSaid()).map(([id, status]) => [id, status])).toEqual([
      [`item-${lineOf(ORDER, 0)}`, 'APPROVED'],
      [`item-${lineOf(ORDER, 1)}`, 'APPROVED'],
    ]);
    expect(await db.refundItem.count({ where: { activeUnitId: { not: null } } })).toBe(2);
    expect(await ledger()).toEqual([cost]);
  });

  it.each([
    { when: 'before it is bought', delivered: false, bought: 1 },
    { when: 'once it is delivered', delivered: true, bought: 2 },
  ])('1 of 2 refused a cancellation, then cancelled, its reverse order read later, $when: refunded once', async ({ delivered, bought }) => {
    const app = await connected();
    await ordered(app, ORDER, [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 2, price: 14.88 }]);
    if (delivered) await bringEsims(app);

    await changes(app, ORDER, () => reverse(app, 'CANCEL', 'REQUEST_REJECT', 1488, 0, '1'), 10);
    await changes(app, ORDER, () => lazada.updateItems(LZ1, ORDER, now(app), 'canceled', [lineOf(ORDER, 0)]));
    await changes(app, ORDER, () => reverse(app, 'CANCEL', 'CANCEL_SUCCESS', 1488, 0, '2'), 10);
    await bringEsims(app);

    expect(await refundsSaid()).toEqual([
      ['RL1', 'REJECTED', '14.88'],
      [`item-${lineOf(ORDER, 0)}`, 'APPROVED', '14.88'],
    ]);
    expect(await db.refundItem.count({ where: { activeUnitId: { not: null } } })).toBe(1);
    expect(provider.calls).toHaveLength(bought);
    expect(await ledger()).toEqual(Array(bought).fill(cost));
  });

  it('1 of 2 asked to be refunded, approved as Lazada cancels it, then its cancellation read: refunded once, the same card', async () => {
    const app = await connected();
    await ordered(app, ORDER, [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 2, price: 14.88 }]);
    await bringEsims(app);
    await changes(app, ORDER, () => reverse(app, 'ONLY_REFUND', 'REFUND_INIT', 1488, 0, '1'), 10);
    const [held] = await db.refundItem.findMany({ where: { activeUnitId: { not: null } } });
    await app.admin.post(`refunds/${held!.refundCaseId}/confirm`, { cards: [held!.esimUnitId] }).expect(204);

    await changes(app, ORDER, () => lazada.updateItems(LZ1, ORDER, now(app), 'canceled', [lineOf(ORDER, 0)]));
    await changes(app, ORDER, () => reverse(app, 'CANCEL', 'CANCEL_SUCCESS', 1488, 0, '2'), 10);

    const refunds = await db.refundCase.findMany({ include: { items: { where: { activeUnitId: { not: null } } } } });
    // The cancellation's own line has its answer in the item's refund: it ends, holding nothing.
    expect(refunds.map((r) => [r.externalRefundId, r.status, r.reason, r.items.map((i) => [i.esimUnitId, Boolean(i.pickedAt)])]).sort(([a], [b]) => (a! < b! ? -1 : 1))).toEqual([
      ['RL2', 'REJECTED', `Refunded once, as item-${lineOf(ORDER, 0)}`, []],
      [`item-${lineOf(ORDER, 0)}`, 'APPROVED', 'Change of mind', [[held!.esimUnitId, true]]], // the request it answers
    ]);
    expect((await cardsOf(db)).map((c) => (c.id === held!.esimUnitId ? `held ${c.status}` : c.status)).sort()).toEqual(['DELIVERED', 'held REFUNDED']);
    expect(provider.calls).toHaveLength(2);
    expect(await ledger()).toEqual([cost, cost]);
  });

  it('1 of 2 refunded by two lines that Lazada approves, with its item still delivered: refunded once', async () => {
    const app = await connected();
    await ordered(app, ORDER, [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 2, price: 14.88 }]);
    await bringEsims(app);

    await changes(app, ORDER, () => reverse(app, 'ONLY_REFUND', 'REFUND_SUCCESS', 1488, 0, '1'), 10);
    await changes(app, ORDER, () => reverse(app, 'ONLY_REFUND', 'REFUND_SUCCESS', 1488, 0, '2'), 10);

    expect(await refundsSaid()).toEqual([
      ['RL2', 'REJECTED', '14.88'], // part of the item's one refund
      [`item-${lineOf(ORDER)}`, 'APPROVED', '14.88'],
    ]);
    expect(await db.refundItem.count({ where: { activeUnitId: { not: null } } })).toBe(1);
    expect(provider.calls).toHaveLength(2);
    expect(await ledger()).toEqual([cost, cost]);
  });

  it('1 of 2 taken back without a reverse order: refunded once, for what was paid for it', async () => {
    const app = await connected();
    await ordered(app, ORDER, [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 2, price: 14.88 }]);
    await bringEsims(app);

    await changes(app, ORDER, () => lazada.updateItems(LZ1, ORDER, now(app), 'returned', [lineOf(ORDER, 1)]));

    expect(await refundsSaid()).toEqual([[`item-${lineOf(ORDER, 1)}`, 'APPROVED', '14.88']]);
    expect(await db.refundItem.count({ where: { activeUnitId: { not: null } } })).toBe(1);
    expect(provider.calls).toHaveLength(2);
    expect(await ledger()).toEqual([cost, cost]);
  });

  it('rejected, lets the card go on', async () => {
    const app = await connected();
    await ordered(app, ORDER, [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 1, price: 14.88 }]);
    await changes(app, ORDER, () => reverse(app, 'ONLY_REFUND', 'REFUND_INIT', 1488), 10);
    await bringEsims(app);
    expect(await statuses()).toEqual(['QUEUED']);

    await changes(app, ORDER, () => reverse(app, 'ONLY_REFUND', 'REFUND_REJECTED', 1488), 10);
    await bringEsims(app);

    expect(await statuses()).toEqual(['DELIVERED']);
    expect((await db.refundCase.findFirstOrThrow()).status).toBe('REJECTED');
    expect(provider.calls).toHaveLength(1);
    expect(await ledger()).toEqual([cost]);
  });

  it('withdrawn and asked again, refunds the one card once', async () => {
    const app = await connected();
    await ordered(app, ORDER, [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 1, price: 14.88 }]);
    await bringEsims(app);
    await changes(app, ORDER, () => reverse(app, 'RETURN', 'RTM_CANCELED', 1488), 10);

    // The buyer asks again, in a reverse order of its own, and this time the seller has the item back.
    await changes(app, ORDER, () => {
      lazada.putReverse(LZ1, {
        reverse_order_id: 'RV2',
        trade_order_id: ORDER,
        request_type: 'RETURN',
        time: now(app),
        lines: [{ reverse_order_line_id: 'RL2', trade_order_line_id: lineOf(ORDER), reverse_status: 'RTM_RECEIVE_ITEM', refund_amount: 1488 }],
      });
      lazada.updateItems(LZ1, ORDER, now(app), 'returned');
    });

    expect((await refundsSaid()).map(([id, status]) => [id, status])).toEqual([
      ['RL1', 'REJECTED'],
      [`item-${lineOf(ORDER)}`, 'APPROVED'],
    ]);
    expect(await statuses()).toEqual(['REFUNDED']);
    expect((await orderOf(ORDER)).reviewNote).toBeNull();
  });

  it('holds one card for a request Lazada refunded, even when an older answer shows it open again', async () => {
    const app = await connected();
    await ordered(app, ORDER, [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 2, price: 14.88 }]);
    await bringEsims(app);

    await changes(app, ORDER, () => reverse(app, 'ONLY_REFUND', 'REFUND_INIT', 1488), 10);
    await changes(app, ORDER, () => reverse(app, 'ONLY_REFUND', 'REFUND_SUCCESS', 1488), 10);
    await changes(app, ORDER, () => reverse(app, 'ONLY_REFUND', 'REFUND_INIT', 1488), 10); // read from a copy not updated yet
    await changes(app, ORDER, () => reverse(app, 'ONLY_REFUND', 'REFUND_SUCCESS', 1488), 10);

    expect(await refundsSaid()).toEqual([[`item-${lineOf(ORDER)}`, 'APPROVED', '14.88']]);
    expect(await db.refundItem.count({ where: { activeUnitId: { not: null } } })).toBe(1);
    expect([await statuses(), provider.calls.length]).toEqual([['DELIVERED', 'DELIVERED'], 2]); // which card is for an admin to say
    expect((await db.financeEntry.findMany()).map((e) => `${e.label} ${e.amountMyr.toFixed(2)}`)).toEqual(['eSIM cost -9.92', 'eSIM cost -9.92']);
  });

  it('lets go of the card of a request saved apart, once it reads that the item refund answered it', async () => {
    const app = await connected();
    await ordered(app, ORDER, [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 2, price: 14.88 }]);
    await bringEsims(app);
    await changes(app, ORDER, () => reverse(app, 'ONLY_REFUND', 'REFUND_INIT', 1488), 10);
    // The item is taken back while its reverse order is missing from Lazada's answer for a while.
    await changes(app, ORDER, () => {
      lazada.sellers.get(LZ1)!.reverses.delete('RV1');
      lazada.updateItems(LZ1, ORDER, now(app), 'returned', [lineOf(ORDER)]);
    });
    expect(await db.refundItem.count({ where: { activeUnitId: { not: null } } })).toBe(2);

    await changes(app, ORDER, () => reverse(app, 'ONLY_REFUND', 'REFUND_SUCCESS', 1488), 10);

    expect(await refundsSaid()).toEqual([
      ['RL1', 'REJECTED', '14.88'],
      [`item-${lineOf(ORDER)}`, 'APPROVED', '14.88'],
    ]);
    expect((await db.refundCase.findFirstOrThrow({ where: { externalRefundId: 'RL1' } })).reason).toBe(`Refunded once, as item-${lineOf(ORDER)}`);
    expect(await db.refundItem.count({ where: { activeUnitId: { not: null } } })).toBe(1);
    expect([provider.calls.length, (await db.financeEntry.findMany()).map((e) => e.label)]).toEqual([2, ['eSIM cost', 'eSIM cost']]);
  });

  it('keeps the card an admin confirmed for a request saved apart, once it reads that the item refund answered it', async () => {
    const app = await connected();
    await ordered(app, ORDER, [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 2, price: 14.88 }]);
    await bringEsims(app);
    await changes(app, ORDER, () => reverse(app, 'ONLY_REFUND', 'REFUND_INIT', 1488), 10);
    const [first, second] = await cardsOf(db);
    await app.admin.post(`refunds/${(await db.refundCase.findFirstOrThrow()).id}/confirm`, { cards: [second!.id] }).expect(204);
    await changes(app, ORDER, () => {
      lazada.sellers.get(LZ1)!.reverses.delete('RV1');
      lazada.updateItems(LZ1, ORDER, now(app), 'returned', [lineOf(ORDER)]);
    });

    await changes(app, ORDER, () => reverse(app, 'ONLY_REFUND', 'REFUND_SUCCESS', 1488), 10);

    const item = await db.refundCase.findFirstOrThrow({ where: { externalRefundId: `item-${lineOf(ORDER)}` }, include: { items: { where: { activeUnitId: { not: null } } } } });
    expect(item.items.map((i) => [i.esimUnitId, i.pickedAt !== null])).toEqual([[second!.id, true]]);
    expect((await cardsOf(db)).map((c) => [c.id, c.status])).toEqual([[first!.id, 'DELIVERED'], [second!.id, 'REFUNDED']]);
  });

  it('shares the money by what was paid for each item, so a voucher on one item counts for its own plan', async () => {
    const app = await connected();
    await db.providerProduct.updateMany({ data: { netPriceUsd: '10.00' } });
    lazada.placeOrder(LZ1, {
      order_id: ORDER,
      time: now(app),
      lines: [
        { sku: 'LZ1-CN-DAY-1GB-03D', quantity: 1, price: 60 },
        { sku: 'LZ1-CN-DATA-5GB-03D', quantity: 1, price: 60 },
      ],
    });
    lazada.sellers.get(LZ1)!.orders.get(ORDER)!.items[0]!.paid_price = '30.00';
    await lazada.push(LZ1, ORDER);
    await app.marketplaceEvents();
    await bringEsims(app);

    // 30 + 60 paid, less 8%: 27.60 and 55.20; each eSIM costs USD 10 x 4.00. By the list prices it would be 1.40 each.
    const day = malaysianDay(app.clock.now());
    const { rows, total } = await app.reports.build(day, day);
    expect(rows.map((r) => [r.type, r.profitMyr])).toEqual([
      ['DAILY_PACK', '-12.40'],
      ['DATA_PACK', '15.20'],
    ]);
    expect([total.profitMyr, total.estimated, provider.calls.length]).toEqual(['2.80', true, 2]);
    expect(await ledger()).toEqual(['eSIM cost USD -10.00 = -40.00', 'eSIM cost USD -10.00 = -40.00']);
  });

  it('is estimated until Lazada has paid out every transaction, which come in parts', async () => {
    const app = await connected();
    await ordered(app, ORDER, [{ sku: 'LZ1-CN-DAY-1GB-03D', quantity: 1, price: 14.88 }]);
    await bringEsims(app);
    await changes(app, ORDER, () => lazada.updateItems(LZ1, ORDER, now(app), 'delivered'));

    transaction(app, 'Item Price Credit', '14.88', 'Not paid');
    await settlements(app);
    expect(await profit(app)).toEqual(['3.77', 'estimated']); // the transactions do not count yet: 14.88 x 0.92 - 9.92
    transaction(app, 'Commission', '-1.19', 'Not paid');
    transaction(app, 'Payment Fee', '-0.30', 'Not paid');
    await settlements(app);
    expect(await profit(app)).toEqual(['3.77', 'estimated']);

    for (const row of lazada.sellers.get(LZ1)!.transactions.get(ORDER)!) lazada.putTransaction(LZ1, ORDER, { ...row, paid_status: 'Paid' });
    await settlements(app);

    expect(await ledger()).toEqual(['Commission MYR -1.19 = -1.19', cost, 'Item Price Credit MYR 14.88 = 14.88', 'Payment Fee MYR -0.30 = -0.30']);
    expect(await profit(app)).toEqual(['3.47', 'settled']); // 14.88 - 1.19 - 0.30 - 9.92
  });
});

describe('the fake Lazada, by hand', () => {
  const byHand = async (path: string, body: object) => {
    const answer = await fetch(`${lazada.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: answer.status, body: await answer.json() };
  };

  it('takes an order, an item cancelled and its reverse order read later, and the money: one refund, 3.77', async () => {
    const app = await connected();
    lazada.options.now = () => app.clock.now().getTime();
    const { body: order } = await byHand('/fake/orders', { sku: 'LZ1-CN-DAY-1GB-03D', quantity: 2, price: 14.88 });
    expect(order).toEqual({ order_id: expect.any(String), order_item_ids: [expect.any(String), expect.any(String)] });
    const [kept, cancelled] = order.order_item_ids as string[];
    await app.marketplaceEvents();
    await bringEsims(app);

    app.clock.advance(MINUTE);
    await byHand(`/fake/orders/${order.order_id}/items`, { status: 'canceled', order_item_ids: [cancelled] });
    await app.marketplaceEvents();
    app.clock.advance(MINUTE);
    const reversed = await byHand(`/fake/orders/${order.order_id}/reverses`, { order_item_id: cancelled, request_type: 'CANCEL', status: 'CANCEL_SUCCESS' });
    expect(reversed.status).toBe(200);
    await app.marketplaceEvents();

    const [refund, ...others] = await db.refundCase.findMany();
    expect(others).toEqual([]);
    expect([refund!.externalRefundId, refund!.status, refund!.buyerRefundMyr?.toFixed(2)]).toEqual([`item-${cancelled}`, 'APPROVED', '14.88']);
    await app.admin.post(`refunds/${refund!.id}/confirm`, { cards: [(await cardsOf(db))[1]!.id] }).expect(204);
    await app.providerRefunds.record((await db.refundItem.findFirstOrThrow({ where: { activeUnitId: { not: null } } })).id, '2.48');
    await byHand(`/fake/orders/${order.order_id}/items`, { status: 'delivered', order_item_ids: [kept] });
    await app.marketplaceEvents();
    await byHand(`/fake/orders/${order.order_id}/transactions`, { fee_name: 'Item Price Credit', amount: '14.88' });
    await byHand(`/fake/orders/${order.order_id}/transactions`, { fee_name: 'Commission', amount: '-1.19' });
    app.clock.advance(DAY);
    await app.settlements();

    expect(await statuses()).toEqual(['DELIVERED', 'REFUNDED']);
    expect(provider.calls).toHaveLength(2);
    expect((await db.financeEntry.findMany()).map((e) => `${e.label} ${e.currency} ${e.amount.toFixed(2)} = ${e.amountMyr.toFixed(2)}`).sort()).toEqual([
      'Commission MYR -1.19 = -1.19',
      'Item Price Credit MYR 14.88 = 14.88',
      'Provider Refund USD 2.48 = 9.92',
      'eSIM cost USD -2.48 = -9.92',
      'eSIM cost USD -2.48 = -9.92',
    ]);
    const p = (await app.profits.of((await orderOf(order.order_id)).id))!;
    expect([p.profitMyr, p.estimated]).toEqual(['3.77', false]); // 14.88 - 1.19 - 2 x 9.92 + 9.92
  });

  it.each([
    ['an order item the order does not have', { order_item_id: '1', status: 'REFUND_INIT' }, 'has no order item 1'],
    ['a request type Lazada does not have', { request_type: 'SWAP' }, 'request_type must be one of'],
    ['a refund that is not an amount', { refund_amount: 'lots' }, 'refund_amount must be an amount'],
    ['a reverse status Lazada does not have', { status: 'REFUND_DONE' }, 'status must be one of'],
  ])('answers 400 to %s', async (_, body, message) => {
    const app = await connected();
    lazada.options.now = () => app.clock.now().getTime();
    const { body: order } = await byHand('/fake/orders', { sku: 'LZ1-CN-DAY-1GB-03D', price: 14.88 });
    await app.marketplaceEvents();
    const answer = await byHand(`/fake/orders/${order.order_id}/reverses`, body);
    expect([answer.status, answer.body.message]).toEqual([400, expect.stringContaining(message)]);
  });

  it('answers 400 to an item status Lazada does not have, and to a reverse order moved to another item', async () => {
    const app = await connected();
    lazada.options.now = () => app.clock.now().getTime();
    const { body: order } = await byHand('/fake/orders', { sku: 'LZ1-CN-DAY-1GB-03D', quantity: 2, price: 14.88 });
    await app.marketplaceEvents();
    const [first, second] = order.order_item_ids as string[];

    const misspelt = await byHand(`/fake/orders/${order.order_id}/items`, { status: 'cancelled' });
    expect([misspelt.status, misspelt.body.message]).toEqual([400, expect.stringContaining('status must be one of')]);
    const unsaid = await byHand(`/fake/orders/${order.order_id}/reverses`, {});
    expect([unsaid.status, unsaid.body.message]).toEqual([400, 'order_item_id is missing']);
    const { body: reverse } = await byHand(`/fake/orders/${order.order_id}/reverses`, { order_item_id: first });
    const moved = await byHand(`/fake/orders/${order.order_id}/reverses`, { reverse_order_id: reverse.reverse_order_id, order_item_id: second });
    expect([moved.status, moved.body.message]).toEqual([400, expect.stringContaining(`is for order item ${first}`)]);
  });
});

describe('Lazada prices and stock', () => {
  const skusOf = (sku: string) => [...lazada.sellers.get(LZ1)!.products.values()].find((p) => p.skus.some((s) => s.SellerSku === sku))?.skus.map((s) => [s.SellerSku, s.price, s.quantity]);
  const publish = async (app: LazadaApp) => {
    app.clock.advance(MINUTE);
    await app.app.get(PricePublishJob).runOnce();
  };
  const variation = () => db.listingVariation.findUniqueOrThrow({ where: { sku: 'LZ1-CN-DAY-1GB-03D' }, include: { listing: true } });

  it('are published to the product the seller created, found by its SKUs', async () => {
    const app = await connected();
    await publish(app);
    expect(skusOf('LZ1-CN-DAY-1GB-03D')).toEqual([
      ['LZ1-CN-DAY-1GB-03D', 14.88, null],
      ['LZ1-CN-DAY-1GB-04D', 17.28, null],
    ]);
    const before = await variation();
    expect([before.listing.externalItemId, before.externalSkuId]).toEqual([expect.stringMatching(/^\d+$/), expect.stringMatching(/^\d+$/)]);

    await app.admin.post(`variations/${before.id}/price`, { priceMyr: '16.00' }).expect(204);
    await db.providerProduct.update({ where: { productCode: china.dayPass1Gb3Days }, data: { active: false } });
    await publish(app);

    expect(skusOf('LZ1-CN-DAY-1GB-03D')).toEqual([
      ['LZ1-CN-DAY-1GB-03D', 16, 0],
      ['LZ1-CN-DAY-1GB-04D', 17.28, null],
    ]);
  });

  it('find the product again when the seller has created it anew', async () => {
    const app = await connected();
    await publish(app);
    const products = lazada.sellers.get(LZ1)!.products;
    const [oldId, old] = [...products].find(([, p]) => p.skus.some((s) => s.SellerSku === 'LZ1-CN-DAY-1GB-03D'))!;
    products.delete(oldId);
    lazada.addProduct(LZ1, old.skus.map((s) => s.SellerSku));
    const { id } = await variation();

    await app.admin.post(`variations/${id}/price`, { priceMyr: '16.00' }).expect(204); // refused: the product is gone
    expect((await variation()).priceError).toMatch(/^Lazada refused: 501/);
    await publish(app);

    expect(skusOf('LZ1-CN-DAY-1GB-03D')).toEqual([
      ['LZ1-CN-DAY-1GB-03D', 16, null],
      ['LZ1-CN-DAY-1GB-04D', 17.28, null],
    ]);
    expect((await variation()).priceError).toBeNull();
  });

  it('say so when the seller has not created the product in Lazada', async () => {
    const app = await connected();
    for (const product of lazada.sellers.get(LZ1)!.products.values()) for (const sku of product.skus) sku.SellerSku = `OTHER-${sku.SellerSku}`;
    await publish(app);

    const { priceError, listing } = await variation();
    expect(priceError).toBe(`Lazada has no product with the SKUs of listing ${listing.code}: create it in Seller Center`);
  });
});
