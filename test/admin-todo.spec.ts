import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TodoAction, TodoEntry } from '../src/admin/api.js';
import type { ChannelRefund } from '../src/refunds/channel-refund.js';
import { Decimal } from '../src/shared/money.js';
import { approveRefund, logIn } from './support/admin.js';
import { china, seedChina } from './support/catalogue.js';
import { useTestDatabase } from './support/database.js';
import { FakeProvider } from './support/fake-provider.js';
import { cardsOf, MINUTE, oneCard, twoCards } from './support/flow.js';
import { assertInvariants } from './support/invariants.js';
import { paid, startMarketplace } from './support/marketplace.js';

const db = useTestDatabase();
let provider: FakeProvider;

beforeEach(async () => {
  provider = new FakeProvider();
  await seedChina(db);
});
afterEach(() => assertInvariants(db, provider));

async function start() {
  const app = await startMarketplace(db, provider);
  await app.polls(); // so that no shop counts as silent
  const admin = await logIn(app.app);
  return {
    ...app,
    admin,
    purchaseAdmin: app.admin,
    todo: async (): Promise<TodoEntry[]> => (await admin.get('todo').expect(200)).body,
  };
}
type App = Awaited<ReturnType<typeof start>>;

const cards = () => cardsOf(db);
const titles = async (app: App) => (await app.todo()).map((entry) => entry.title);
/** The only entry, which must need this. */
async function only<K extends TodoAction['kind']>(app: App, kind: K) {
  const entries = await app.todo();
  expect(entries.map((entry) => entry.action.kind)).toEqual([kind]);
  return entries[0]! as TodoEntry & { action: Extract<TodoAction, { kind: K }> };
}
async function bringEsims(app: App) {
  await app.purchases();
  for (const key of provider.sales.keys()) await app.notify(provider.issuedWebhook(key));
  await app.deliveries();
}
const refund = (change: Partial<ChannelRefund> = {}): ChannelRefund => ({
  externalRefundId: 'R1',
  status: 'REQUESTED',
  reason: null,
  totalMyr: new Decimal('14.88'),
  requestedAt: new Date('2026-01-15T03:59:30Z'),
  items: [{ externalItemId: '1', quantity: 1 }],
  ...change,
});
async function shopee(app: App, refunds: ChannelRefund[] = [], order = paid()) {
  await app.platformHas('SP1', order, app.clock.now(), refunds);
  await app.pushed('SP1', order.externalOrderId);
}
const website = async (app: App, order: object = oneCard) => (await app.placeOrder(order).expect(200)).body.orderPage as string;

describe('the to-do list', () => {
  it('is empty while everything goes well', async () => {
    const app = await start();
    await website(app);
    await shopee(app);
    expect(await app.todo()).toEqual([]);
    await bringEsims(app);
    expect(await app.todo()).toEqual([]);
  });

  it('has a purchase that failed, until it is bought again', async () => {
    const app = await start();
    await website(app);
    provider.script.push(async () => ({ kind: 'rejected', code: '4010' }));
    await app.purchases();
    const [card] = await cards();

    const entry = await only(app, 'purchase-failed');
    expect(entry).toMatchObject({
      urgency: 'buyer',
      title: 'An eSIM could not be bought',
      detail: 'Card 1 of 1: our balance at the provider is too low (4010)',
      order: { externalOrderId: 'W1002', channel: 'WEBSITE', shopCode: 'WEB' },
      since: '2026-01-15T03:58:00.000Z',
      action: { cardId: card!.id, productCode: china.dayPass1Gb3Days, canRefund: true, lowBalance: true },
    });
    await app.admin.post(`cards/${entry.action.cardId}/retry`).expect(204);
    expect(await app.todo()).toEqual([]);
    await bringEsims(app);
  });

  it('has the refund instead, once the failed card is being refunded', async () => {
    const app = await start();
    const page = await website(app);
    provider.script.push(async () => ({ kind: 'rejected', code: '4009' }));
    await app.purchases();
    await app.askRefund(page, { requestId: 'R1', cards: [(await cards())[0]!.id] }).expect(200);

    const entry = await only(app, 'open-refund');
    expect(entry).toMatchObject({ urgency: 'buyer', title: 'A refund waits for your decision', detail: '1 eSIM' });
    await approveRefund(app.admin, entry.action.refundId, 204);
    expect(await app.todo()).toEqual([]); // it was never bought, so the provider owes us nothing
  });

  it('has a purchase whose result stays unknown, until the admin finds out', async () => {
    const app = await start();
    await website(app);
    provider.script.push(...Array.from({ length: 10 }, () => async () => ({ kind: 'unknown' as const, reason: 'timed out' })));
    for (let i = 0; i < 10; i++) {
      await app.purchases();
      expect(await app.todo()).toHaveLength(i < 9 ? 0 : 1);
      app.clock.advance(2 * MINUTE);
    }

    const entry = await only(app, 'result-unknown');
    expect(entry).toMatchObject({ urgency: 'buyer', title: 'We do not know whether an eSIM was bought' });
    await app.polls();
    await app.admin.post(`attempts/${entry.action.attemptId}/not-bought`).expect(204);
    expect((await only(app, 'purchase-failed')).detail).toBe('Card 1 of 1: the provider did not sell it (NOT_AT_PROVIDER)');
  });

  it('has an order the provider took, but sent no eSIM for', async () => {
    const app = await start();
    await website(app);
    await app.purchases();
    await db.providerOrder.updateMany({ data: { createdAt: app.clock.now() } });
    app.clock.advance(60 * MINUTE - 1);
    await app.polls();
    expect(await app.todo()).toEqual([]);

    app.clock.advance(1);
    const { providerOrderNo } = (await cards())[0]!.attempts[0]!;
    const entry = await only(app, 'result-unknown');
    expect(entry).toMatchObject({ urgency: 'buyer', detail: `Card 1 of 1: ask the provider about order ${providerOrderNo}` });
    await bringEsims(app);
    expect(await app.todo()).toEqual([]);
  });

  it('lets the admin say that the provider never sold an order it took', async () => {
    const app = await start();
    await website(app);
    provider.script.push(async () => ({ kind: 'accepted', providerOrderNo: 'PV-LOST' }));
    await app.purchases();
    await db.providerOrder.updateMany({ data: { createdAt: app.clock.now() } });
    app.clock.advance(60 * MINUTE);
    await app.polls();

    const { attemptId } = (await only(app, 'result-unknown')).action;
    expect((await app.admin.post(`attempts/${attemptId}/look-up`).expect(200)).body).toEqual({ result: 'not found' });
    provider.lookupScript.push(async () => Promise.reject(new Error('Provider unreachable')));
    expect((await app.admin.post(`attempts/${attemptId}/look-up`).expect(502)).body.message).toBe('The provider cannot be asked right now');
    await app.admin.post(`attempts/${attemptId}/not-bought`).expect(204);
    await only(app, 'purchase-failed');
  });

  it('has a SKU we do not know, until the admin picks its product', async () => {
    const app = await start();
    await shopee(app, [], paid({ items: [{ externalItemId: '1', sku: 'SP1-WHAT', quantity: 2, unitPriceMyr: new Decimal('14.88') }] }));

    const entry = await only(app, 'pick-product');
    expect(entry).toMatchObject({ urgency: 'buyer', detail: '2 x SP1-WHAT: nothing is bought until you pick the product' });
    await app.admin.post(`items/${entry.action.itemId}/product`, { productCode: china.dayPass1Gb3Days }).expect(204);
    expect(await app.todo()).toEqual([]);
    await bringEsims(app);
  });

  it('has an order that changed after it was paid, until the admin has looked at it', async () => {
    const app = await start();
    await shopee(app);
    const changedTo = (quantity: number) =>
      shopee(app, [], paid({ items: [{ externalItemId: '1', sku: 'SP1-CN-DAY-1GB-03D', quantity, unitPriceMyr: new Decimal('14.88') }] }));
    await changedTo(3);

    const entry = await only(app, 'mark-reviewed');
    expect(entry.detail).toBe('Changed after payment, to 3 x SP1-CN-DAY-1GB-03D: nothing was bought or refunded for it');
    await app.admin.post(`orders/${entry.action.orderId}/reviewed`).expect(204);
    expect(await app.todo()).toEqual([]);
    await changedTo(3); // the platform says the same again
    expect(await app.todo()).toEqual([]);
    await changedTo(4);
    await only(app, 'mark-reviewed');
  });

  it('has an order delivered in part, when it stays that way for half an hour', async () => {
    const app = await start();
    await website(app, twoCards);
    provider.script.push(async (input) => provider.accept(input), async () => ({ kind: 'unknown', reason: 'timed out' }));
    await bringEsims(app);
    expect((await cards()).map((c) => c.status)).toEqual(['DELIVERED', 'PURCHASING']);
    app.clock.advance(30 * MINUTE - 1);
    await app.polls();
    expect(await app.todo()).toEqual([]);

    app.clock.advance(1);
    expect(await only(app, 'open-order')).toMatchObject({
      urgency: 'buyer',
      title: 'An order is not shipped yet',
      detail: '1 of 2 eSIMs delivered. Card 2 of 2 is purchasing',
    });
    await bringEsims(app);
    expect(await app.todo()).toEqual([]);
  });

  it('has an eSIM that cannot be delivered', async () => {
    const app = await start();
    await shopee(app);
    const send = vi.spyOn(app.marketplace('SHOPEE'), 'sendEsim').mockRejectedValue(new Error('Chat is down'));
    await bringEsims(app);
    app.clock.advance(30 * MINUTE);
    await app.polls();

    expect((await only(app, 'open-order')).detail).toBe('0 of 2 eSIMs delivered. Card 1 of 2 is not delivered, Card 2 of 2 is not delivered');
    send.mockRestore();
    await app.deliveries();
    expect(await app.todo()).toEqual([]);
  });

  it('has a Shopee refund, first to decide there, then to say which card it was for', async () => {
    const app = await start();
    await shopee(app);
    await bringEsims(app);

    await shopee(app, [refund()]);
    expect(await only(app, 'open-refund')).toMatchObject({
      urgency: 'buyer',
      title: "A refund waits in Shopee's seller center",
      detail: '1 eSIM: see here whether it was used, then decide there',
      since: '2026-01-15T03:59:30.000Z',
    });
    await shopee(app, [refund({ status: 'APPROVED' })]);
    const entry = await only(app, 'open-refund');
    expect(entry).toMatchObject({ urgency: 'money', title: 'Say which eSIM was refunded' });
    await app.admin.post(`refunds/${entry.action.refundId}/confirm`, { cards: [(await cards())[0]!.id] }).expect(204);

    // Now the provider owes us for it.
    await only(app, 'provider-refund');
  });

  it('has the money the provider owes for a refunded eSIM, until it is recorded, even as 0', async () => {
    const app = await start();
    const page = await website(app);
    await bringEsims(app);
    const { id } = (await app.askRefund(page, { requestId: 'R1', cards: [(await cards())[0]!.id] }).expect(200)).body;
    await app.approveRefund(id);

    const entry = await only(app, 'provider-refund');
    expect(entry).toMatchObject({ urgency: 'money', detail: 'Card 1 of 1: ask the provider for USD 2.48 back' });
    await app.admin.post(`provider-refunds/${entry.action.refund.id}/requested`).expect(204);
    expect((await only(app, 'provider-refund')).detail).toBe("Card 1 of 1: record the provider's answer");
    await app.admin.post(`provider-refunds/${entry.action.refund.id}/amount`, { usd: '0' }).expect(204);
    expect(await app.todo()).toEqual([]);
  });

  it('has an extra eSIM, until what the provider gave back for it is recorded', async () => {
    const app = await start();
    await website(app);
    await app.purchases();
    const [card] = await cards();
    const key = card!.attempts[0]!.idempotencyKey;
    await app.notify(provider.failedWebhook(key, '5044'));
    app.clock.advance(5 * MINUTE);
    await bringEsims(app); // both attempts bought one
    const extra = (await cards())[0]!.attempts.find((attempt) => attempt.status === 'EXTRA')!;

    const entry = await only(app, 'provider-refund');
    expect(entry).toMatchObject({ urgency: 'money', title: 'An eSIM was bought that no order needs', action: { refund: { kind: 'extra', id: extra.id } } });
    await app.admin.post(`extra-esims/${extra.id}/requested`).expect(204);
    expect((await only(app, 'provider-refund')).detail).toBe("Card 1 of 1: record the provider's answer");
    await app.admin.post(`extra-esims/${extra.id}/amount`, { usd: '2.48' }).expect(204);
    expect(await app.todo()).toEqual([]);
  });

  it('has a refunded eSIM in use that the provider cannot end', async () => {
    const app = await start();
    const page = await website(app);
    await bringEsims(app);
    const [card] = await cards();
    const key = card!.attempts[0]!.idempotencyKey;
    const { id } = (await app.askRefund(page, { requestId: 'R1', cards: [card!.id] }).expect(200)).body;
    await app.approveRefund(id);
    await app.providerRefunds.record((await db.refundItem.findFirstOrThrow()).id, '0');
    provider.terminateAnswer = 'unsupported';
    await app.notify(provider.orderStatusWebhook(key, 'INUSE', '2026-01-16T10:00:00Z'));
    await app.stoppedCards();

    const { detail, action } = await only(app, 'contact-provider');
    expect(detail).toBe('Card 1 of 1: The provider cannot terminate this type of card. Contact the provider');
    const { providerOrderNo, iccid } = action;
    expect([providerOrderNo, iccid]).toEqual([card!.attempts[0]!.providerOrderNo, card!.iccid]);
    await app.notify(provider.orderStatusWebhook(key, 'TERMINATION', '2026-01-17T10:00:00Z'));
    expect(await app.todo()).toEqual([]);
  });

  it('has a large price change, until it is approved', async () => {
    const app = await start();
    await db.providerProduct.update({ where: { productCode: china.dataPlan5Gb3Days }, data: { netPriceUsd: '6.00' } });

    const entries = await app.todo();
    expect(entries.map((e) => [e.urgency, e.title, e.detail])).toContainEqual([
      'money',
      'A price changes by more than 20%',
      'WEB-CN-DATA-5GB-03D: RM 27.84 → RM 36.00 (+29.31%)',
    ]);
    const { action } = entries.find((e) => e.shopCode === 'WEB')! as { action: { approve: { variationId: string; priceMyr: string } } };
    await app.admin.post('price-changes/approve', { prices: [action.approve] }).expect(204);
    expect((await app.todo()).filter((e) => e.detail.startsWith('WEB'))).toEqual([]);
  });

  it('has a price below cost, until a better one is set', async () => {
    const app = await start();
    const variation = await db.listingVariation.findUniqueOrThrow({ where: { sku: 'WEB-CN-DATA-5GB-03D' } });
    await app.admin.post(`variations/${variation.id}/price`, { priceMyr: '10.00' }).expect(204);

    const { action } = await only(app, 'price');
    expect([action.approve, action.publish]).toEqual([null, null]);
    expect(action.options).toEqual([{ variationId: variation.id, sku: 'WEB-CN-DATA-5GB-03D', priceMyr: '10.00' }]);
    for (const wrong of ['0', '-1', 'free', '1.005']) {
      await app.admin.post(`variations/${variation.id}/price`, { priceMyr: wrong }).expect(409);
    }
    await app.admin.post(`variations/${variation.id}/price`, { priceMyr: '30.00' }).expect(204);
    expect(await app.todo()).toEqual([]);
  });

  it('has a price or stock that could not be published, until the platform takes it', async () => {
    const app = await start();
    const variation = await db.listingVariation.findUniqueOrThrow({ where: { sku: 'LZ1-CN-DATA-5GB-03D' } });
    const push = vi.spyOn(app.marketplace('LAZADA'), 'pushPrices').mockRejectedValue(new Error('Rate limited'));
    await app.admin.post(`variations/${variation.id}/price`, { priceMyr: '30.00' }).expect(204);

    const [entry, ...others] = (await app.todo()).filter((e) => e.detail.startsWith('LZ1-CN-DATA-5GB-03D')) as [TodoEntry];
    expect(others).toEqual([]);
    expect(entry).toMatchObject({ urgency: 'other', detail: 'LZ1-CN-DATA-5GB-03D: Price: Rate limited', action: { kind: 'price', publish: variation.listingId } });
    expect((await app.admin.post(`listings/${variation.listingId}/publish`).expect(409)).body.message).toBe('Not published: Price: Rate limited');
    push.mockRestore();
    await app.admin.post(`listings/${variation.listingId}/publish`).expect(204);
    expect(await app.todo()).toEqual([]);

    // Its stock: the push fails, and then the provider sells the product again.
    const sells = (active: boolean) => db.providerProduct.update({ where: { productCode: china.dataPlan5Gb3Days }, data: { active } });
    const stock = vi.spyOn(app.marketplace('LAZADA'), 'pushStock').mockRejectedValue(new Error('Rate limited'));
    await sells(false);
    await app.admin.post(`listings/${variation.listingId}/publish`).expect(409);
    expect((await app.todo()).map((e) => e.detail)).toEqual(['LZ1-CN-DATA-5GB-03D: Stock: Rate limited']);
    stock.mockRestore();
    await sells(true);
    await app.admin.post(`listings/${variation.listingId}/publish`).expect(204);
    expect(await app.todo()).toEqual([]);
  });

  it('has a message that keeps failing, until it is handled', async () => {
    const app = await start();
    const shop = await db.shop.findUniqueOrThrow({ where: { code: 'SP1' } });
    await app.push(shop, 'NOT-THERE');
    for (let i = 0; i < 3; i++) {
      expect(await app.todo()).toEqual([]);
      app.clock.advance(5 * MINUTE);
      await app.marketplaceEvents();
    }

    const entry = await only(app, 'retry-event');
    expect(entry).toMatchObject({ urgency: 'other', detail: 'From SHOPEE, tried 3 times. Shop SP1 has no order NOT-THERE' });
    await app.platformHas('SP1', paid({ externalOrderId: 'NOT-THERE' }));
    await app.admin.post(`events/${entry.action.eventId}/retry`).expect(204);
    await app.marketplaceEvents();
    expect(await app.todo()).toEqual([]);
  });

  it('lets the admin ignore a message that can never be handled', async () => {
    const app = await start();
    await app.push(await db.shop.findUniqueOrThrow({ where: { code: 'SP1' } }), 'NOT-THERE');
    for (let i = 0; i < 3; i++) {
      app.clock.advance(5 * MINUTE);
      await app.marketplaceEvents();
    }
    const { eventId } = (await only(app, 'retry-event')).action;

    await app.admin.post(`events/${eventId}/ignore`).expect(204);
    app.clock.advance(5 * MINUTE);
    await app.marketplaceEvents();

    expect(await app.todo()).toEqual([]);
  });

  it('has a shop that has not answered for half an hour', async () => {
    const app = await start();
    const silent = vi.spyOn(app.marketplace('LAZADA'), 'listUpdatedOrders').mockRejectedValue(new Error('Platform error'));
    app.clock.advance(30 * MINUTE);
    await app.polls();

    const entry = await only(app, 'poll-shop');
    expect(entry).toMatchObject({ urgency: 'other', shopCode: 'LZ1', title: 'A shop cannot be asked for its orders', detail: 'Lazada MY shop' });
    expect((await app.admin.post(`shops/${entry.action.shopId}/poll`).expect(502)).body.message).toBe('Lazada MY shop still cannot be reached');
    silent.mockRestore();
    await app.admin.post(`shops/${entry.action.shopId}/poll`).expect(204);
    expect(await app.todo()).toEqual([]);
  });

  it('puts waiting buyers first, then money at risk, then the rest, the oldest first in each', async () => {
    const app = await start();
    // Money: a refunded eSIM. The rest: a message that fails.
    const page = await website(app);
    await bringEsims(app);
    const { id } = (await app.askRefund(page, { requestId: 'R1', cards: [(await cards())[0]!.id] }).expect(200)).body;
    await app.approveRefund(id);
    await app.push(await db.shop.findUniqueOrThrow({ where: { code: 'SP1' } }), 'NOT-THERE');
    for (let i = 0; i < 3; i++) {
      app.clock.advance(5 * MINUTE);
      await app.marketplaceEvents();
    }
    // Waiting buyers: two orders whose SKU we do not know, the newer one first to come.
    const strange = (externalOrderId: string, placedAt: string) =>
      paid({ externalOrderId, placedAt: new Date(placedAt), items: [{ externalItemId: '1', sku: 'SP1-WHAT', quantity: 1, unitPriceMyr: new Decimal('1.00') }] });
    await shopee(app, [], strange('NEWER', '2026-01-15T04:10:00Z'));
    await shopee(app, [], strange('OLDER', '2026-01-15T04:05:00Z'));

    expect((await app.todo()).map((e) => [e.urgency, e.order?.externalOrderId ?? null])).toEqual([
      ['buyer', 'OLDER'],
      ['buyer', 'NEWER'],
      ['money', 'W1002'],
      ['other', null],
    ]);
    expect(await titles(app)).toHaveLength(4);
  });
});
