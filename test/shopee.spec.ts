import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShopeeMarketplace } from '../src/channels/shopee/shopee-marketplace.js';
import { PricePublishJob } from '../src/pricing/price-publish-job.js';
import { PricePublisher } from '../src/pricing/price-publisher.js';
import { Decimal } from '../src/shared/money.js';
import type { TodoEntry } from '../src/admin/api.js';
import type { FakeShopee } from '../fake-server/fake-shopee.js';
import { Secrets } from '../src/shared/secrets.js';
import { china, seedChina } from './support/catalogue.js';
import { useTestDatabase } from './support/database.js';
import { FakeProvider } from './support/fake-provider.js';
import { cardsOf, MINUTE } from './support/flow.js';
import { assertInvariants } from './support/invariants.js';
import { fakeShopee, seconds, SP1, SP2, startWithShopee, type ShopeeApp } from './support/shopee.js';

const db = useTestDatabase();
let provider: FakeProvider;
let shopee: FakeShopee;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

beforeEach(async () => {
  provider = new FakeProvider();
  await seedChina(db);
  shopee = await fakeShopee(db);
});
afterEach(() => assertInvariants(db, provider));

/** The system with both Shopee shops authorized. */
async function connected() {
  const app = await startWithShopee(db, provider, shopee);
  await app.authorize('SP1', SP1);
  await app.authorize('SP2', SP2);
  return app;
}
const now = (app: ShopeeApp) => seconds(app.clock.now());
/** A buyer orders, and Shopee pushes it to us. */
async function ordered(app: ShopeeApp, orderSn: string, lines: { sku: string; quantity: number; price?: number }[], shopId = SP1) {
  shopee.placeOrder(shopId, { order_sn: orderSn, time: now(app), lines });
  expect(await shopee.push(shopId, orderSn)).toBe(204);
  await app.marketplaceEvents();
}
/** The order changes in Shopee, and Shopee pushes it. */
async function changes(app: ShopeeApp, orderSn: string, change: Parameters<FakeShopee['updateOrder']>[3], shopId = SP1) {
  app.clock.advance(MINUTE);
  shopee.updateOrder(shopId, orderSn, now(app), change);
  await shopee.push(shopId, orderSn);
  await app.marketplaceEvents();
}
async function bringEsims(app: ShopeeApp) {
  await app.purchases();
  for (const key of provider.sales.keys()) await app.notify(provider.issuedWebhook(key));
  await app.deliveries();
}
const cards = () => cardsOf(db);
const statuses = async () => (await cards()).map((c) => c.status);
const todo = async (app: ShopeeApp): Promise<TodoEntry[]> => (await app.admin.get('todo').expect(200)).body;
const orderOf = (externalOrderId: string, code = 'SP1') => db.order.findFirstOrThrow({ where: { externalOrderId, shop: { code } }, include: { items: true } });

describe('connecting a Shopee shop', () => {
  it("goes through Shopee's authorization, and keeps the shop's tokens encrypted", async () => {
    const app = await startWithShopee(db, provider, shopee);
    expect((await todo(app)).map((e) => [e.title, e.detail])).toEqual([
      ['A Shopee shop needs authorization', 'Shopee MY shop 1: no order is read, and no price sent, until its seller authorizes us'],
      ['A Shopee shop needs authorization', 'Shopee MY shop 2: no order is read, and no price sent, until its seller authorizes us'],
    ]);

    expect(await app.authorize('SP1', SP1)).toMatchObject({ status: 302, location: '/admin/#/todo' });

    const shop = await db.shop.findUniqueOrThrow({ where: { code: 'SP1' }, include: { credential: true } });
    const credential = shop.credential!;
    const token = app.app.get(Secrets).decrypt(credential.accessTokenEnc, credential.keyVersion);
    expect(token).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.stringify(credential)).not.toContain(token);
    expect([shop.externalShopId, credential.status]).toEqual([String(SP1), 'ACTIVE']);
    expect(credential.accessExpiresAt).toEqual(new Date(app.clock.now().getTime() + 4 * HOUR));
    expect((await todo(app)).map((e) => e.detail)).toEqual([expect.stringMatching(/^Shopee MY shop 2:/)]);
  });

  it('refuses a link that is not ours, or a Shopee shop that is another of ours already', async () => {
    const app = await startWithShopee(db, provider, shopee);
    const code = shopee.authorize(SP1);
    const forged = await (await import('supertest')).default(app.app.getHttpServer()).get(`/admin/shopee/authorized?code=${code}&shop_id=${SP1}&state=${(await app.shop('SP1')).id}.9999999999999.x`);
    expect([forged.status, forged.text]).toEqual([400, expect.stringContaining('not ours')]);
    await app.admin.post('shops/no-such-shop/authorize').expect(404);
    await app.admin.post(`shops/${(await app.shop('WEB')).id}/authorize`).expect(400);

    await app.authorize('SP1', SP1);
    const twice = await app.authorize('SP2', SP1);
    expect([twice.status, twice.text]).toEqual([400, expect.stringContaining('That Shopee shop is SP1 already')]);
    const swapped = await app.authorize('SP1', SP2);
    expect([swapped.status, swapped.text]).toEqual([400, expect.stringContaining('Shopee MY shop 1 is another Shopee shop')]);
  });

  it('refreshes a token before it ends, and when Shopee refuses it', async () => {
    const app = await connected();
    await app.polls();
    expect(shopee.stats.refreshes).toBe(0);

    app.clock.advance(4 * HOUR - 4 * MINUTE); // less than 5 minutes left
    await app.polls();
    expect(shopee.stats.refreshes).toBe(2); // one for each shop
    shopee.refuseAccessTokens();
    app.clock.advance(10 * MINUTE);
    await app.polls();

    expect(shopee.stats.refreshes).toBe(4);
    expect(await db.shop.count({ where: { channel: 'SHOPEE', lastPolledAt: app.clock.now() } })).toBe(2);
  });

  it('uses a refresh token once, when two processes need a new token at the same moment', async () => {
    const first = await connected();
    const second = await startWithShopee(db, provider, shopee);
    for (const app of [first, second]) app.clock.advance(4 * HOUR);
    shopee.slowRefresh(300);

    await Promise.all([first.polls(), second.polls()]);

    expect(shopee.stats.refreshes).toBe(2); // once for each shop
    expect(await db.shopCredential.count({ where: { status: 'ACTIVE' } })).toBe(2);
  });

  it('needs authorization again when Shopee refuses the refresh token, and stops calling meanwhile', async () => {
    const app = await connected();
    shopee.refuseRefreshTokens();
    app.clock.advance(4 * HOUR);

    await app.polls();
    const callsSince = shopee.stats.calls.length;
    app.clock.advance(HOUR);
    await app.polls();

    expect(shopee.stats.calls.length).toBe(callsSince);
    expect((await db.shopCredential.findMany()).map((c) => c.status)).toEqual(['NEEDS_REAUTH', 'NEEDS_REAUTH']);
    expect((await todo(app)).map((e) => [e.urgency, e.title])).toEqual([
      ['buyer', 'A Shopee shop needs authorization'],
      ['buyer', 'A Shopee shop needs authorization'],
    ]);
    await app.authorize('SP1', SP1);
    expect(await todo(app)).toHaveLength(1);
  });

  it('stays connected when Shopee is down while it refreshes, and refreshes once it is back', async () => {
    const app = await connected();
    shopee.failRefreshes(2);
    app.clock.advance(4 * HOUR);

    await app.polls();
    expect((await db.shopCredential.findMany()).map((c) => c.status)).toEqual(['ACTIVE', 'ACTIVE']);
    app.clock.advance(MINUTE);
    await app.polls();

    expect(await db.shop.count({ where: { channel: 'SHOPEE', lastPolledAt: app.clock.now() } })).toBe(2);
  });

  it('reads every page of orders', { timeout: 30_000 }, async () => {
    const app = await connected();
    for (let i = 0; i < 101; i++) shopee.placeOrder(SP1, { order_sn: `2601150${String(i).padStart(3, '0')}`, time: now(app) - 60, lines: [{ sku: 'SP1-CN-DAY-1GB-03D', quantity: 1 }], paid: false });

    await app.polls();

    expect(await db.order.count()).toBe(101);
  });

  it('is on the to-do list 7 days before its authorization ends', async () => {
    const app = await connected();
    const ends = (days: number) => db.shopCredential.updateMany({ where: { shop: { code: 'SP1' } }, data: { authExpiresAt: new Date(app.clock.now().getTime() + days * DAY) } });
    await ends(8);
    expect(await todo(app)).toEqual([]);

    await ends(7);

    expect((await todo(app)).map((e) => [e.urgency, e.title, e.action])).toEqual([
      ['other', 'Shopee authorization ends soon', { kind: 'authorize-shop', shopId: (await app.shop('SP1')).id }],
    ]);
    await ends(0);
    expect((await todo(app)).map((e) => [e.urgency, e.title])).toEqual([['buyer', 'A Shopee shop needs authorization']]);
  });
});

describe('a Shopee order', () => {
  it('comes with a signed push, is bought and delivered; a push not from Shopee is refused', async () => {
    const app = await connected();
    shopee.placeOrder(SP1, { order_sn: '260115AAA', time: now(app), lines: [{ sku: 'SP1-CN-DAY-1GB-03D', quantity: 2, price: 14.88 }] });
    const forged = await fetch(shopee.options.callbackUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'f'.repeat(64) },
      body: JSON.stringify({ shop_id: SP1, code: 3, data: { ordersn: '260115AAA' } }),
    });
    expect(forged.status).toBe(401);
    expect((await fetch(shopee.options.callbackUrl, { method: 'POST' })).status).toBe(401);
    expect(await db.inboundEvent.count()).toBe(0);

    // Sent again, as Shopee does when it is not sure we had it: stored once.
    expect(await shopee.push(SP1, '260115AAA', 2)).toBe(204);
    expect(await db.inboundEvent.count()).toBe(1);
    await app.marketplaceEvents();
    await bringEsims(app);

    const order = await orderOf('260115AAA');
    expect(order).toMatchObject({ channelStatus: 'READY_TO_SHIP', buyerRegion: 'Selangor', paidAt: new Date(now(app) * 1000) });
    expect(order.buyerPaidMyr!.toFixed(2)).toBe('29.76');
    expect(order.items.map((i) => [i.sellerSku, i.quantity, i.unitPriceMyr.toFixed(2)])).toEqual([['SP1-CN-DAY-1GB-03D', 2, '14.88']]);
    expect([await statuses(), provider.calls.length]).toEqual([['DELIVERED', 'DELIVERED'], 2]);
  });

  it('answers a push with 2xx and an empty body', async () => {
    const app = await connected();
    shopee.placeOrder(SP1, { order_sn: '260115AAA', time: now(app), lines: [{ sku: 'SP1-CN-DAY-1GB-03D', quantity: 1 }] });
    const body = JSON.stringify({ shop_id: SP1, code: 3, timestamp: 1, data: { ordersn: '260115AAA', status: 'READY_TO_SHIP' } });
    const { createHmac } = await import('node:crypto');
    const sign = createHmac('sha256', shopee.options.partnerKey).update(`${shopee.options.signedUrl}|${body}`).digest('hex');

    const answer = await fetch(shopee.options.callbackUrl, { method: 'POST', headers: { 'content-type': 'application/json', authorization: sign }, body });

    expect([answer.status, await answer.text()]).toEqual([204, '']);
  });

  it('keeps two options of one listing apart, and two shops apart', async () => {
    const app = await connected();
    const lines = [
      { sku: 'SP1-CN-DAY-1GB-03D', quantity: 1, price: 14.88 },
      { sku: 'SP1-CN-DAY-1GB-04D', quantity: 2, price: 17.28 },
    ];
    await ordered(app, '260115AAA', lines);
    // The other shop has an order with the same number.
    await ordered(app, '260115AAA', [{ sku: 'SP2-CN-DAY-1GB-03D', quantity: 1, price: 14.88 }], SP2);

    const first = await orderOf('260115AAA', 'SP1');
    expect(first.items.map((i) => [i.sellerSku, i.quantity]).sort()).toEqual([
      ['SP1-CN-DAY-1GB-03D', 1],
      ['SP1-CN-DAY-1GB-04D', 2],
    ]);
    expect((await orderOf('260115AAA', 'SP2')).items.map((i) => i.sellerSku)).toEqual(['SP2-CN-DAY-1GB-03D']);
    expect(new Set(first.items.map((i) => i.externalItemId)).size).toBe(2);
    await app.purchases();
    expect(provider.calls.map((c) => c.productCode).sort()).toEqual(
      [china.dayPass1Gb3Days, china.dayPass1Gb3Days, china.dayPass1Gb4Days, china.dayPass1Gb4Days].sort(),
    );
    for (const key of provider.sales.keys()) await app.notify(provider.issuedWebhook(key));
  });

  it('is found by polling, and so is one whose only change is a return', async () => {
    const app = await connected();
    shopee.placeOrder(SP1, { order_sn: '260115AAA', time: now(app) - 60, lines: [{ sku: 'SP1-CN-DAY-1GB-03D', quantity: 1 }] });
    await app.polls();
    expect(await db.order.count()).toBe(1);
    await bringEsims(app);

    app.clock.advance(20 * MINUTE);
    shopee.putReturn(SP1, { return_sn: 'R1', order_sn: '260115AAA', status: 'REQUESTED', refund_amount: 14.88, create_time: now(app), time: now(app), item: [] });
    await app.polls();

    expect((await db.refundCase.findMany()).map((r) => [r.externalRefundId, r.status, r.reason])).toEqual([['R1', 'REQUESTED', 'CHANGE_MIND']]);
  });

  it('is cancelled: every card is refunded, and Shopee pays nothing', async () => {
    const app = await connected();
    await ordered(app, '260115AAA', [{ sku: 'SP1-CN-DAY-1GB-03D', quantity: 2, price: 14.88 }]);
    await app.purchases();
    await changes(app, '260115AAA', { order_status: 'CANCELLED' });
    for (const key of provider.sales.keys()) await app.notify(provider.issuedWebhook(key));
    shopee.setEscrow(SP1, '260115AAA', 0);
    await app.settlements();

    const order = await orderOf('260115AAA');
    expect([order.cancelledAt, order.settledAt]).toEqual([app.clock.now(), app.clock.now()]);
    expect(await statuses()).toEqual(['REFUNDED', 'REFUNDED']);
    // Bought before the cancellation: 2 x 2.48 x 4.00 lost, until the provider gives it back.
    expect(provider.calls).toHaveLength(2);
    expect((await db.financeEntry.findMany({ orderBy: { label: 'asc' } })).map((e) => `${e.label} ${e.amountMyr.toFixed(2)}`)).toEqual(['Escrow 0.00', 'eSIM cost -9.92', 'eSIM cost -9.92']);
    expect((await app.profits.of(order.id))!.profitMyr).toBe('-19.84');
  });

  it('is cancelled after payment, before we read it: paid, refunded in full, and nothing bought', async () => {
    const app = await connected();
    const placed = now(app);
    shopee.placeOrder(SP1, { order_sn: '260115AAA', time: placed, lines: [{ sku: 'SP1-CN-DAY-1GB-03D', quantity: 1, price: 14.88 }] });
    shopee.updateOrder(SP1, '260115AAA', placed + 60, { order_status: 'CANCELLED' });
    await shopee.push(SP1, '260115AAA');
    await app.marketplaceEvents();
    await bringEsims(app);
    shopee.setEscrow(SP1, '260115AAA', 0);
    await app.settlements();

    const order = await orderOf('260115AAA');
    expect([order.paidAt, order.buyerPaidMyr?.toFixed(2), order.cancelledAt]).toEqual([new Date(placed * 1000), '14.88', app.clock.now()]);
    expect([provider.calls.length, await statuses()]).toEqual([0, ['CANCELLED']]);
    expect((await db.financeEntry.findMany()).map((e) => `${e.label} ${e.amountMyr.toFixed(2)}`)).toEqual(['Escrow 0.00']);
    expect(await app.profits.of(order.id)).toMatchObject({ profitMyr: '0.00', estimated: false });
    const day = new Date(placed * 1000 + 8 * HOUR).toISOString().slice(0, 10);
    expect((await app.reports.build(day, day)).total).toMatchObject({ cards: 1, refundedCards: 1, profitMyr: '0.00' });
  });
});

describe('Shopee refunds and money', () => {
  const returned = (app: ShopeeApp, status: string, refund: number, quantity = 1) =>
    shopee.putReturn(SP1, {
      return_sn: 'R1',
      order_sn: '260115AAA',
      status,
      refund_amount: refund,
      create_time: now(app),
      time: now(app),
      item: [{ item_id: [...shopee.shops.get(SP1)!.items].find(([, i]) => i.item_sku === 'CN-DAY-1-3GB-01-03D')![0], model_id: shopee.shops.get(SP1)!.orders.get('260115AAA')!.item_list[0]!.model_id, amount: quantity, item_price: 14.88 }],
    });
  /** The order as Shopee settles it: its escrow, and completed. */
  async function settles(app: ShopeeApp, escrow: number) {
    shopee.setEscrow(SP1, '260115AAA', escrow);
    await changes(app, '260115AAA', { order_status: 'COMPLETED' });
    app.clock.advance(DAY);
    await app.settlements();
  }
  const ledger = async () =>
    (await db.financeEntry.findMany()).map((e) => `${e.label} ${e.currency} ${e.amount.toFixed(2)} = ${e.amountMyr.toFixed(2)}`).sort((a, b) => a.localeCompare(b));
  const profit = async (app: ShopeeApp) => {
    const p = (await app.profits.of((await orderOf('260115AAA')).id))!;
    return [p.profitMyr, p.estimated ? 'estimated' : 'settled'];
  };
  const cost = 'eSIM cost USD -2.48 = -9.92';

  it('refunded before use, the provider returns all: 0.00', async () => {
    const app = await connected();
    await ordered(app, '260115AAA', [{ sku: 'SP1-CN-DAY-1GB-03D', quantity: 1, price: 14.88 }]);
    await bringEsims(app);

    returned(app, 'REQUESTED', 14.88);
    await changes(app, '260115AAA', { order_status: 'TO_RETURN' });
    expect(await statuses()).toEqual(['DELIVERED']);
    returned(app, 'ACCEPTED', 14.88);
    await changes(app, '260115AAA', { order_status: 'TO_RETURN' });
    expect(await statuses()).toEqual(['REFUNDED']);
    await app.providerRefunds.record((await db.refundItem.findFirstOrThrow()).id, '2.48');
    await settles(app, 0);

    expect(await ledger()).toEqual(['Escrow MYR 0.00 = 0.00', cost, 'Provider Refund USD 2.48 = 9.92']);
    expect(await profit(app)).toEqual(['0.00', 'settled']);
  });

  it('refunded after use, the provider returns USD 1.00: -5.92', async () => {
    const app = await connected();
    await ordered(app, '260115AAA', [{ sku: 'SP1-CN-DAY-1GB-03D', quantity: 1, price: 14.88 }]);
    await bringEsims(app);
    await app.notify(provider.orderStatusWebhook(provider.calls[0]!.idempotencyKey, 'INUSE', '2026-01-15T05:00:00Z'));

    returned(app, 'ACCEPTED', 14.88);
    await changes(app, '260115AAA', { order_status: 'TO_RETURN' });
    await app.providerRefunds.record((await db.refundItem.findFirstOrThrow()).id, '1.00');
    await settles(app, 0);

    expect(await ledger()).toEqual(['Escrow MYR 0.00 = 0.00', cost, 'Provider Refund USD 1.00 = 4.00']);
    expect(await profit(app)).toEqual(['-5.92', 'settled']);
  });

  it('1 of 3 refunded, the provider returns all for it: 4.56', async () => {
    const app = await connected();
    await ordered(app, '260115AAA', [{ sku: 'SP1-CN-DAY-1GB-03D', quantity: 3, price: 14.88 }]);
    await bringEsims(app);

    returned(app, 'ACCEPTED', 14.88);
    await changes(app, '260115AAA', { order_status: 'TO_RETURN' });
    expect(await statuses()).toEqual(['DELIVERED', 'DELIVERED', 'DELIVERED']); // which one is for an admin to say
    const refund = await db.refundCase.findFirstOrThrow();
    await app.admin.post(`refunds/${refund.id}/confirm`, { cards: [(await cards())[1]!.id] }).expect(204);
    await app.providerRefunds.record((await db.refundItem.findFirstOrThrow({ where: { activeUnitId: { not: null } } })).id, '2.48');
    // Shopee keeps 18% of what is left: 29.76 x 0.82 = 24.4032
    await settles(app, 24.4);

    expect(await statuses()).toEqual(['DELIVERED', 'REFUNDED', 'DELIVERED']);
    expect(await ledger()).toEqual(['Escrow MYR 24.40 = 24.40', cost, cost, cost, 'Provider Refund USD 2.48 = 9.92']);
    expect(await profit(app)).toEqual(['4.56', 'settled']); // 24.40 - 29.76 + 9.92
  });

  it('closed or cancelled by the buyer, lets the card go on', async () => {
    const app = await connected();
    await ordered(app, '260115AAA', [{ sku: 'SP1-CN-DAY-1GB-03D', quantity: 1, price: 14.88 }]);
    returned(app, 'REQUESTED', 14.88);
    await changes(app, '260115AAA', { order_status: 'TO_RETURN' });
    await bringEsims(app);
    expect(await statuses()).toEqual(['QUEUED']);

    returned(app, 'CLOSED', 14.88);
    await changes(app, '260115AAA', { order_status: 'COMPLETED' });
    await bringEsims(app);

    expect(await statuses()).toEqual(['DELIVERED']);
    expect((await db.refundCase.findFirstOrThrow()).status).toBe('REJECTED');
  });

  it('is estimated until Shopee completes the order and releases its escrow', async () => {
    const app = await connected();
    await ordered(app, '260115AAA', [{ sku: 'SP1-CN-DAY-1GB-03D', quantity: 1, price: 14.88 }]);
    await bringEsims(app);
    shopee.setEscrow(SP1, '260115AAA', 12.2);
    await app.settlements();
    expect(await profit(app)).toEqual(['2.28', 'estimated']); // the escrow does not count yet: 14.88 x 0.82 - 9.92

    await settles(app, 12.2);

    expect(await profit(app)).toEqual(['2.28', 'settled']); // 12.20 - 9.92
  });
});

describe('the fake Shopee, by hand', () => {
  const byHand = async (path: string, body: object | null) => {
    const answer = await fetch(`${shopee.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: answer.status, body: await answer.json() };
  };

  it('takes an order of two options, a return of one, and the order completed: the money as for one sold through Shopee', async () => {
    const app = await connected();
    shopee.options.now = () => app.clock.now().getTime();
    const ordered = await byHand('/fake/orders', {
      shop_id: SP1,
      lines: [{ sku: 'SP1-CN-DAY-1GB-03D', quantity: 2, price: 14.88 }, { sku: 'SP1-CN-DAY-1GB-04D', quantity: 1, price: 17.28 }],
    });
    expect(ordered.status).toBe(200);
    const orderSn: string = ordered.body.order_sn;
    await app.marketplaceEvents();
    await bringEsims(app);
    expect(provider.calls).toHaveLength(3);

    app.clock.advance(MINUTE);
    const asked = await byHand(`/fake/orders/${orderSn}/returns`, { shop_id: SP1, sku: 'SP1-CN-DAY-1GB-04D' });
    expect(asked.body).toEqual({ order_sn: orderSn, return_sn: expect.any(String), status: 'REQUESTED' });
    await app.marketplaceEvents();
    expect((await db.refundCase.findFirstOrThrow()).status).toBe('REQUESTED');
    // A change that does not say its status keeps it.
    expect((await byHand(`/fake/orders/${orderSn}/returns`, { shop_id: SP1, return_sn: asked.body.return_sn, refund_amount: '17.28' })).body.status).toBe('REQUESTED');
    app.clock.advance(MINUTE);
    await byHand(`/fake/orders/${orderSn}/returns`, { shop_id: SP1, return_sn: asked.body.return_sn, status: 'ACCEPTED' });
    await app.marketplaceEvents();
    expect(await statuses()).toEqual(['DELIVERED', 'DELIVERED', 'REFUNDED']); // the only card of its option
    await app.providerRefunds.record((await db.refundItem.findFirstOrThrow()).id, '2.88');

    // Shopee keeps 18% of what is left: 29.76 x 0.82 = 24.4032
    await byHand(`/fake/orders/${orderSn}/complete`, { shop_id: SP1, escrow: 24.4 });
    await app.marketplaceEvents();
    app.clock.advance(DAY);
    await app.settlements();

    const refund = await db.refundCase.findFirstOrThrow();
    expect([refund.status, refund.buyerRefundMyr?.toFixed(2)]).toEqual(['APPROVED', '17.28']);
    expect((await db.financeEntry.findMany()).map((e) => `${e.label} ${e.currency} ${e.amount.toFixed(2)} = ${e.amountMyr.toFixed(2)}`).sort()).toEqual([
      'Escrow MYR 24.40 = 24.40',
      'Provider Refund USD 2.88 = 11.52',
      'eSIM cost USD -2.48 = -9.92',
      'eSIM cost USD -2.48 = -9.92',
      'eSIM cost USD -2.88 = -11.52',
    ]);
    const p = (await app.profits.of((await orderOf(orderSn)).id))!;
    expect([p.profitMyr, p.estimated]).toEqual(['4.56', false]); // 24.40 - 2 x 9.92 - 11.52 + 11.52
  });

  it('cancels an order by hand before its eSIM is bought: none is bought, and no money moves', async () => {
    const app = await connected();
    shopee.options.now = () => app.clock.now().getTime();
    const { body } = await byHand('/fake/orders', { shop_id: SP1, sku: 'SP1-CN-DAY-1GB-03D', price: 14.88 });
    await app.marketplaceEvents();
    app.clock.advance(MINUTE);
    expect((await byHand(`/fake/orders/${body.order_sn}/cancel`, { shop_id: SP1 })).status).toBe(200);
    await app.marketplaceEvents();
    await bringEsims(app);

    expect((await orderOf(body.order_sn)).cancelledAt).not.toBeNull();
    expect(provider.calls).toHaveLength(0);
    expect(await statuses()).toEqual(['CANCELLED']);
    expect(await db.financeEntry.count()).toBe(0);
  });

  it.each([
    ['a shop that is not there', '/fake/orders', { shop_id: 1, sku: 'SP1-CN-DAY-1GB-03D' }, 'shop_id must be one of'],
    ['an order that is not there', '/fake/orders/NOPE/cancel', { shop_id: SP1 }, 'has no order NOPE'],
    ['an option the order does not have', null, { shop_id: SP1, sku: 'SP1-CN-DAY-1GB-04D' }, 'has no SP1-CN-DAY-1GB-04D'],
    ['more cards than the order has', null, { shop_id: SP1, quantity: 2 }, 'has 1 of SP1-CN-DAY-1GB-03D'],
    ['a return status Shopee does not have', null, { shop_id: SP1, status: 'MAYBE' }, 'status must be one of'],
    ['a body that is not an object', '/fake/orders', null, 'The body must be a JSON object'],
  ])('answers 400 to %s', async (_, path, body, message) => {
    const app = await connected();
    shopee.options.now = () => app.clock.now().getTime();
    const { body: order } = await byHand('/fake/orders', { shop_id: SP1, sku: 'SP1-CN-DAY-1GB-03D', price: 14.88 });
    await app.marketplaceEvents();
    const answer = await byHand(path ?? `/fake/orders/${order.order_sn}/returns`, body);
    expect([answer.status, answer.body.message]).toEqual([400, expect.stringContaining(message)]);
  });
});

describe('Shopee prices and stock', () => {
  const models = (shopId: number, itemSku: string) =>
    [...shopee.shops.get(shopId)!.items.values()].find((i) => i.item_sku === itemSku)!.models.map((m) => [m.model_sku, m.price, m.stock]);

  it('are published to the listing the seller created, found by its SKUs', async () => {
    const app = await connected();
    const publish = async () => {
      app.clock.advance(MINUTE);
      await app.app.get((await import('../src/pricing/price-publish-job.js')).PricePublishJob).runOnce();
    };
    await publish();
    expect(models(SP1, 'CN-DAY-1-3GB-01-03D')).toEqual([['SP1-CN-DAY-1GB-03D', 14.88, null]]);
    const variation = await db.listingVariation.findUniqueOrThrow({ where: { sku: 'SP1-CN-DAY-1GB-03D' }, include: { listing: true } });
    expect([variation.listing.externalItemId, variation.externalSkuId]).toEqual([expect.stringMatching(/^\d+$/), expect.stringMatching(/^\d+$/)]);

    await app.admin.post(`variations/${variation.id}/price`, { priceMyr: '16.00' }).expect(204);
    await db.providerProduct.update({ where: { productCode: china.dayPass1Gb3Days }, data: { active: false } });
    await publish();

    expect(models(SP1, 'CN-DAY-1-3GB-01-03D')).toEqual([['SP1-CN-DAY-1GB-03D', 16, 0]]);
    expect(models(SP2, 'CN-DAY-1-3GB-01-03D')).toEqual([['SP2-CN-DAY-1GB-03D', 14.88, 0]]);
  });

  it('find the listing again when the seller has created it anew', async () => {
    const app = await connected();
    const publish = async () => {
      app.clock.advance(MINUTE);
      await app.app.get((await import('../src/pricing/price-publish-job.js')).PricePublishJob).runOnce();
    };
    await publish();
    const items = shopee.shops.get(SP1)!.items;
    const [oldId] = [...items].find(([, i]) => i.item_sku === 'CN-DAY-1-3GB-01-03D')!;
    items.delete(oldId);
    shopee.addListing(SP1, 'CN-DAY-1-3GB-01-03D', ['SP1-CN-DAY-1GB-03D']);
    const variation = await db.listingVariation.findUniqueOrThrow({ where: { sku: 'SP1-CN-DAY-1GB-03D' } });

    await app.admin.post(`variations/${variation.id}/price`, { priceMyr: '16.00' }).expect(204); // refused: the item is gone
    expect((await db.listingVariation.findUniqueOrThrow({ where: { id: variation.id } })).priceError).toMatch(/^Shopee refused: error_item_not_found/);
    await publish();

    expect(models(SP1, 'CN-DAY-1-3GB-01-03D')).toEqual([['SP1-CN-DAY-1GB-03D', 16, null]]);
    expect((await db.listingVariation.findUniqueOrThrow({ where: { id: variation.id } })).priceError).toBeNull();
  });

  it('say so when the seller has not created the listing in Shopee', async () => {
    const app = await connected();
    for (const item of shopee.shops.get(SP1)!.items.values()) if (item.item_sku === 'CN-DAY-1-3GB-01-03D') item.item_sku = 'SOMETHING-ELSE';
    app.clock.advance(MINUTE);
    await app.app.get((await import('../src/pricing/price-publish-job.js')).PricePublishJob).runOnce();

    const variation = await db.listingVariation.findUniqueOrThrow({ where: { sku: 'SP1-CN-DAY-1GB-03D' } });
    expect(variation.priceError).toBe('Shopee has no listing whose parent SKU is CN-DAY-1-3GB-01-03D: create it in Seller Centre');
  });

  describe("when Shopee took a push but its answer was lost", () => {
    const LISTING = 'CN-DAY-1-3GB-01-03D'; // one option on SP1
    async function start() {
      const app = await connected();
      const publisher = app.app.get(PricePublisher);
      await publisher.publishPrices((await option()).listingId);
      return { app, publisher, market: app.app.get(ShopeeMarketplace) };
    }
    const option = () => db.listingVariation.findUniqueOrThrow({ where: { sku: 'SP1-CN-DAY-1GB-03D' } });
    const providerSells = (active: boolean) => db.providerProduct.update({ where: { productCode: china.dayPass1Gb3Days }, data: { active } });
    /** The next call of this push reaches Shopee, and its answer is lost. */
    function answerLost(market: ShopeeMarketplace, push: 'pushPrices' | 'pushStock') {
      const send = (market[push] as (...args: unknown[]) => Promise<void>).bind(market);
      vi.spyOn(market, push).mockImplementationOnce(async (...args: unknown[]) => {
        await send(...args);
        throw new Error('No answer');
      });
    }

    it('sends the price again, even when a stock push of the option fails meanwhile', async () => {
      const { app, publisher, market } = await start();
      const { id, listingId } = await option();
      answerLost(market, 'pushPrices');
      await app.admin.post(`variations/${id}/price`, { priceMyr: '16.00' }).expect(204);
      expect(models(SP1, LISTING)).toEqual([['SP1-CN-DAY-1GB-03D', 16, null]]); // taken, but we never heard
      await providerSells(false);
      vi.spyOn(market, 'pushStock').mockRejectedValueOnce(new Error('Shopee is down'));
      await publisher.publishStock(listingId);
      // Both are shown, as one entry.
      const failed = (await todo(app)).filter((e) => e.title === 'A price or stock could not be published').map((e) => e.detail);
      expect(failed).toEqual(['SP1-CN-DAY-1GB-03D: Price: No answer; Stock: Shopee is down']);
      await providerSells(true);

      // Back to what we last know Shopee had: sent all the same, as it may have taken 16.00.
      await app.admin.post(`variations/${id}/price`, { priceMyr: '14.88' }).expect(204);
      await publisher.publishStock(listingId);

      expect(models(SP1, LISTING)).toEqual([['SP1-CN-DAY-1GB-03D', 14.88, 999]]);
      expect(await option()).toMatchObject({ publishedPriceMyr: new Decimal('14.88'), publishedInStock: true, priceError: null, stockError: null });
    });

    it('sends the stock again, even when a price push of the option fails meanwhile', async () => {
      const { app, publisher, market } = await start();
      const { id, listingId } = await option();
      await providerSells(false);
      answerLost(market, 'pushStock');
      await publisher.publishStock(listingId);
      expect(models(SP1, LISTING)).toEqual([['SP1-CN-DAY-1GB-03D', 14.88, 0]]); // taken, but we never heard
      await providerSells(true);
      vi.spyOn(market, 'pushPrices').mockRejectedValueOnce(new Error('Shopee is down'));
      await app.admin.post(`variations/${id}/price`, { priceMyr: '16.00' }).expect(204);

      app.clock.advance(MINUTE);
      await app.app.get(PricePublishJob).runOnce();

      expect(models(SP1, LISTING)).toEqual([['SP1-CN-DAY-1GB-03D', 16, 999]]); // on sale again
      expect(await option()).toMatchObject({ publishedPriceMyr: new Decimal('16.00'), publishedInStock: true, priceError: null, stockError: null });
    });
  });

  it('are not sent to a shop that is not authorized yet', async () => {
    const app = await startWithShopee(db, provider, shopee);
    app.clock.advance(MINUTE);
    await app.app.get((await import('../src/pricing/price-publish-job.js')).PricePublishJob).runOnce();

    expect(shopee.stats.calls).toEqual([]);
    expect(await db.listingVariation.count({ where: { OR: [{ priceError: { not: null } }, { stockError: { not: null } }] } })).toBe(0);
    expect(await db.listingVariation.count({ where: { sku: { startsWith: 'WEB' }, publishedPriceMyr: null } })).toBe(0);
  });
});
