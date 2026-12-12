import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrderDetail, OrderList, ProviderRefundDetail, RefundDetail } from '../src/admin/api.js';
import { TodoList } from '../src/admin/todo-list.js';
import { Prisma } from '../src/generated/prisma/client.js';
import type { ChannelRefund } from '../src/refunds/channel-refund.js';
import { Decimal } from '../src/shared/money.js';
import { approveRefund, logIn } from './support/admin.js';
import { china, seedChina } from './support/catalogue.js';
import { useTestDatabase } from './support/database.js';
import { FakeProvider, signed } from './support/fake-provider.js';
import { cardsOf, order as threeCards, twoCards } from './support/flow.js';
import { assertInvariants } from './support/invariants.js';
import { paid, startMarketplace, unpaid } from './support/marketplace.js';

const db = useTestDatabase();
let provider: FakeProvider;

beforeEach(async () => {
  provider = new FakeProvider();
  await seedChina(db);
});
afterEach(() => assertInvariants(db, provider));

async function start() {
  const app = await startMarketplace(db, provider);
  return { ...app, admin: await logIn(app.app), purchaseAdmin: app.admin };
}
type App = Awaited<ReturnType<typeof start>>;

const cards = () => cardsOf(db);
const statuses = async () => (await cards()).map((c) => c.status);
async function bringEsims(app: App) {
  await app.purchases();
  for (const key of provider.sales.keys()) await app.notify(provider.issuedWebhook(key));
  await app.deliveries();
}
const refund = (change: Partial<ChannelRefund> = {}): ChannelRefund => ({
  externalRefundId: 'R1',
  status: 'REQUESTED',
  reason: 'CHANGE_MIND',
  totalMyr: new Decimal('14.88'),
  requestedAt: new Date('2026-01-15T03:59:30Z'),
  items: [{ externalItemId: '1', quantity: 1 }],
  ...change,
});
/** The platform reports a Shopee order of two cards, with these refunds. */
async function shopee(app: App, refunds: ChannelRefund[] = [], order = paid()) {
  await app.platformHas('SP1', order, app.clock.now(), refunds);
  await app.pushed('SP1', order.externalOrderId);
}
/** A website order; returns its page. */
const website = async (app: App, order: object = twoCards) => (await app.placeOrder(order).expect(200)).body.orderPage as string;
const orderId = async () => (await db.order.findFirstOrThrow()).id;
const order = async (app: App): Promise<OrderDetail> => (await app.admin.get(`orders/${await orderId()}`).expect(200)).body;

describe('a busy database', () => {
  it('makes an admin page answer 503, to be asked again', async () => {
    const app = await startMarketplace(db, provider);
    const admin = await logIn(app.app);
    const busy = new Prisma.PrismaClientKnownRequestError('Transaction API error: Unable to start a transaction in the given time.', { code: 'P2028', clientVersion: 'test' });
    vi.spyOn(app.app.get(TodoList), 'list').mockRejectedValueOnce(busy);

    const answer = await admin.get('todo').expect(503);
    expect(answer.headers['retry-after']).toBe('1');
    await admin.get('todo').expect(200);
  });
});

describe('the orders page', () => {
  it('lists orders, the newest first, with their cards and profit', async () => {
    const app = await start();
    await shopee(app);
    await bringEsims(app);
    const later = new Date('2026-01-15T03:58:30Z');
    await app.platformHas('SP1', unpaid({ externalOrderId: 'UNPAID', placedAt: later }));
    await app.pushed('SP1', 'UNPAID');

    const { orders, total }: OrderList = (await app.admin.get('orders').expect(200)).body;

    expect(total).toBe(2);
    expect(orders).toEqual([
      expect.objectContaining({ externalOrderId: 'UNPAID', state: 'unpaid', cards: [], profitMyr: null }),
      {
        id: expect.any(String),
        externalOrderId: '260115ABC',
        channel: 'SHOPEE',
        shopCode: 'SP1',
        placedAt: '2026-01-15T03:58:00.000Z',
        state: 'shipped',
        cards: [{ status: 'DELIVERED', refund: null }, { status: 'DELIVERED', refund: null }],
        profitMyr: '4.56', // 29.76 x 0.82 = 24.40, less 2 x 9.92
        estimated: true,
        reviewNote: null,
      },
    ]);
  });

  it('finds orders by their number or channel, 20 to a page', async () => {
    const app = await start();
    for (let i = 10; i < 31; i++) {
      const placedAt = new Date(Date.UTC(2026, 0, 15, 3, i));
      await app.platformHas('SP1', unpaid({ externalOrderId: `SHOP${i}`, placedAt }));
      await app.pushed('SP1', `SHOP${i}`);
    }
    await website(app);
    const found = async (query: string) => {
      const { orders, total } = (await app.admin.get(`orders?${query}`).expect(200)).body as OrderList;
      return [orders.map((o) => o.externalOrderId), total];
    };

    expect(await found('search=shop2')).toEqual([['20', '21', '22', '23', '24', '25', '26', '27', '28', '29'].reverse().map((n) => `SHOP${n}`), 10]);
    expect(await found('channel=WEBSITE')).toEqual([['W1003'], 1]);
    expect(await found('channel=SHOPEE&page=2')).toEqual([['SHOP10'], 21]);
    await app.admin.get('orders?channel=AMAZON').expect(400);
  });

  it("shows an order's cards, and where each amount of its profit comes from, but no QR code", async () => {
    const app = await start();
    const page = await website(app);
    await bringEsims(app);
    const [first] = await cards();

    const shown = await order(app);

    expect(shown).toMatchObject({ orderPage: page, buyerPaidMyr: '29.76', state: 'shipped', profitMyr: '9.03', estimated: false });
    expect(shown.items).toEqual([
      { id: expect.any(String), plan: 'China 1GB/Day · 3 Days', sku: 'WEB-CN-DAY-1GB-03D', quantity: 2, unitPriceMyr: '14.88', canPickProduct: false },
    ]);
    expect(shown.cardDetails[0]).toEqual({
      id: first!.id,
      label: 'Card 1 of 2',
      plan: 'China 1GB/Day · 3 Days',
      status: 'DELIVERED',
      refund: null,
      iccid: first!.iccid,
      providerOrderNo: first!.attempts[0]!.providerOrderNo,
      usage: 'unclear',
      deliveredAt: app.clock.now().toISOString(),
      terminatedAt: null,
      terminateError: null,
      attempts: [{ id: first!.attempts[0]!.id, attemptNo: 1, status: 'ISSUED', productCode: china.dayPass1Gb3Days, failure: null, waitingForAdmin: false }],
      canResend: false,
      canRetry: false,
      canRefund: true,
    });
    // 29.76, its fee of 3%, and 2 x 2.48 x 4.00
    expect(shown.profit!.entries.map((e) => [e.source, e.label, e.amountMyr])).toEqual([
      ['CHANNEL', 'Buyer paid', '29.76'],
      ['CHANNEL', 'Gateway fee', '-0.89'],
      ['PROVIDER_COST', 'eSIM cost', '-9.92'],
      ['PROVIDER_COST', 'eSIM cost', '-9.92'],
    ]);
    await app.admin.get('orders/unknown').expect(404);
  });

  it('sends a delivered card again, and only that', async () => {
    const app = await start();
    await shopee(app);
    await bringEsims(app);
    const [first, second] = await cards();
    const { messages } = app.marketplace('SHOPEE');

    await app.admin.post(`cards/${first!.id}/resend`).expect(204);
    expect(messages).toHaveLength(3);
    expect(messages[2]).toEqual(messages[0]);

    await shopee(app, [refund()]); // it holds the first
    const held = await app.admin.post(`cards/${first!.id}/resend`).expect(409);
    expect(held.body.message).toBe('This card has a refund');
    expect((await order(app)).cardDetails.map((c) => [c.refund, c.canResend])).toEqual([['held', false], [null, true]]);
    await app.channelRefunds.confirm((await db.refundCase.findFirstOrThrow()).id, [second!.id]);
    await shopee(app, [refund({ status: 'APPROVED' })]);
    await app.admin.post(`cards/${second!.id}/resend`).expect(409);

    expect(messages).toHaveLength(3);
    expect((await order(app)).cardDetails.map((c) => [c.status, c.refund])).toEqual([['DELIVERED', null], ['REFUNDED', 'stopped']]);
  });

  it('says so when a card cannot be sent again, and logs no QR code', async () => {
    const app = await start();
    await shopee(app);
    await bringEsims(app);
    const [first] = await cards();
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    vi.spyOn(app.marketplace('SHOPEE'), 'sendEsim').mockRejectedValue(new Error(`Refused: ${first!.lpa}`));

    const refused = await app.admin.post(`cards/${first!.id}/resend`).expect(409);

    expect(refused.body.message).toBe('The platform did not take it: try again later');
    expect(JSON.stringify(error.mock.calls)).not.toContain(first!.lpa);
    expect(error).toHaveBeenCalledWith(`Sending card ${first!.id} again failed (Error)`);
    vi.restoreAllMocks();
  });

  it('has nothing to send again for the website, or before delivery', async () => {
    const app = await start();
    await website(app);
    await shopee(app);
    for (const card of await cards()) await app.admin.post(`cards/${card.id}/resend`).expect(409);
    await bringEsims(app);

    const onWebsite = (await cards()).find((card) => card.orderItem.sellerSku.startsWith('WEB'))!;
    await app.admin.post(`cards/${onWebsite.id}/resend`).expect(409);
  });

  it('buys a failed card again, as another product if the admin says so', async () => {
    const app = await start();
    const page = await website(app);
    provider.script.push(async () => ({ kind: 'rejected', code: '4010' }), async () => ({ kind: 'rejected', code: '4013' }));
    await app.purchases();
    const [first, second] = await cards();
    expect((await order(app)).cardDetails.map((c) => [c.status, c.canRetry, c.attempts[0]!.failure])).toEqual([
      ['FAILED', true, 'our balance at the provider is too low (4010)'],
      ['FAILED', true, 'the provider does not sell this product (4013)'],
    ]);

    await app.admin.post(`cards/${first!.id}/retry`).expect(204);
    await app.admin.post(`cards/${first!.id}/retry`).expect(409);
    await app.admin.post(`cards/${second!.id}/retry`, { productCode: 'NONE' }).expect(404);
    await app.admin.post(`cards/${second!.id}/retry`, { productCode: china.dayPass1Gb4Days }).expect(204);
    await bringEsims(app);

    expect(provider.calls.slice(2).map((c) => c.productCode)).toEqual([china.dayPass1Gb3Days, china.dayPass1Gb4Days]);
    expect(await statuses()).toEqual(['DELIVERED', 'DELIVERED']);
    expect(provider.sales.size).toBe(2);
    // Paid 2 x RM 14.88, less a 3% fee (0.8928); USD 2.48 x 4.00 for the first card, and the 4-day plan, USD 2.88 x 4.00, for the second
    const ledger = await db.financeEntry.findMany({ orderBy: { amountMyr: 'desc' } });
    expect(ledger.map((e) => [e.source, e.esimUnitId, e.amount.toFixed(2), e.amountMyr.toFixed(2)])).toEqual([
      ['CHANNEL', null, '29.76', '29.76'],
      ['CHANNEL', null, '-0.89', '-0.89'],
      ['PROVIDER_COST', first!.id, '-2.48', '-9.92'],
      ['PROVIDER_COST', second!.id, '-2.88', '-11.52'],
    ]);
    // Each card names the plan it was bought as, not the one ordered.
    const plans = ['China 1GB/Day · 3 Days', 'China 1GB/Day · 4 Days'];
    expect((await order(app)).cardDetails.map((c) => c.plan)).toEqual(plans);
    expect((await app.orderPage(page).expect(200)).body.cards.map((c: { plan: string }) => c.plan)).toEqual(plans);

    // So do the refunds pages, down to the eSIM the provider is asked to take back.
    const { id } = (await app.askRefund(page, { requestId: 'R1', cards: [second!.id] }).expect(200)).body;
    const [asked] = (await app.admin.get('refunds').expect(200)).body.refunds as RefundDetail[];
    expect(asked!.cards.map((c) => [c.cardId, c.plan])).toEqual([[second!.id, 'China 1GB/Day · 4 Days']]);
    await approveRefund(app.admin, id, 204);
    const [back] = (await app.admin.get('provider-refunds').expect(200)).body as ProviderRefundDetail[];
    expect([back!.label, back!.plan, back!.costUsd]).toEqual(['Card 2 of 2', 'China 1GB/Day · 4 Days', '2.88']);
    const afterRefund = await db.financeEntry.findMany({ orderBy: { amountMyr: 'desc' } });
    expect(afterRefund.map((e) => [e.label, e.esimUnitId, e.amount.toFixed(2), e.amountMyr.toFixed(2)])).toEqual([
      ['Buyer paid', null, '29.76', '29.76'],
      ['Gateway fee', null, '-0.89', '-0.89'],
      ['eSIM cost', first!.id, '-2.48', '-9.92'],
      ['eSIM cost', second!.id, '-2.88', '-11.52'],
      ['Buyer Refund', second!.id, '-14.88', '-14.88'],
    ]);
  });

  it('buys every card that failed for want of balance again', async () => {
    const app = await start();
    await website(app);
    provider.script.push(async () => ({ kind: 'rejected', code: '4010' }), async () => ({ kind: 'rejected', code: '4010' }));
    await app.purchases();

    expect((await app.admin.post('cards/retry-after-top-up').expect(200)).body).toEqual({ retried: 2 });
    await bringEsims(app);
    expect(await statuses()).toEqual(['DELIVERED', 'DELIVERED']);
  });

  it('settles a purchase whose result is unknown', async () => {
    const app = await start();
    await website(app);
    provider.script.push(async () => ({ kind: 'unknown', reason: 'timed out' }), async (input) => {
      provider.sell(input);
      return { kind: 'unknown', reason: 'timed out' };
    });
    await app.purchases();
    await db.providerOrder.updateMany({ data: { nextRunAt: null } }); // suppose it was tried 10 times
    const [never, sold] = (await cards()).map((card) => card.attempts[0]!.id);

    expect((await app.admin.post(`attempts/${never}/look-up`).expect(200)).body).toEqual({ result: 'not found' });
    expect((await app.admin.post(`attempts/${sold}/look-up`).expect(200)).body).toEqual({ result: 'found' });
    await app.admin.post(`attempts/${sold}/not-bought`).expect(409);
    await app.admin.post(`attempts/${never}/not-bought`).expect(204);

    expect(await statuses()).toEqual(['FAILED', 'ISSUED']);
  });

  it('lets the admin pick the product of a SKU we do not know', async () => {
    const app = await start();
    await shopee(app, [], paid({ items: [{ externalItemId: '1', sku: 'SP1-WHAT', quantity: 1, unitPriceMyr: new Decimal('14.88') }] }));
    const [item] = (await order(app)).items;
    expect([item!.plan, item!.canPickProduct]).toEqual(['SP1-WHAT', true]);

    await app.admin.post(`items/${item!.id}/product`, {}).expect(400);
    await app.admin.post(`items/${item!.id}/product`, { productCode: china.unlimited4Days }).expect(204);
    await bringEsims(app);

    const [known] = (await order(app)).items;
    expect([known!.plan, known!.canPickProduct]).toEqual(['China Unlimited · 4 Days', false]);
    expect(await statuses()).toEqual(['DELIVERED']);
  });

  it('lists what the provider sells', async () => {
    const app = await start();
    await db.providerProduct.update({ where: { productCode: china.unlimited4Days }, data: { active: false } });

    expect((await app.admin.get('products').expect(200)).body).toEqual([
      { productCode: china.dayPass1Gb3Days, plan: 'China 1GB/Day · 3 Days', netPriceUsd: '2.48' },
      { productCode: china.dayPass1Gb4Days, plan: 'China 1GB/Day · 4 Days', netPriceUsd: '2.88' },
      { productCode: china.dataPlan5Gb3Days, plan: 'China 5GB · 3 Days', netPriceUsd: '4.64' },
    ]);
  });
});

/** The ledger without what the buyer paid: what each refund did to it. */
const ledger = async () =>
  (await db.financeEntry.findMany({ where: { label: { notIn: ['Buyer paid', 'Gateway fee'] } } }))
    .map((e) => `${e.label} ${e.currency} ${e.amount.toFixed(2)} = MYR ${e.amountMyr.toFixed(2)}`)
    .sort();
const cost = 'eSIM cost USD -2.48 = MYR -9.92';

describe('the refunds page', () => {
  const list = async (app: App, query = ''): Promise<RefundDetail[]> => (await app.admin.get(`refunds${query}`).expect(200)).body.refunds;
  const providerRefunds = async (app: App): Promise<ProviderRefundDetail[]> => (await app.admin.get('provider-refunds').expect(200)).body;

  it('decides a website refund, knowing whether each card was used', async () => {
    const app = await start();
    const page = await website(app, threeCards);
    await bringEsims(app);
    const [first, , third] = await cards();
    const { id } = (await app.askRefund(page, { requestId: 'R1', cards: [first!.id, third!.id], reason: 'Trip cancelled' }).expect(200)).body;
    provider.statuses.set(third!.attempts[0]!.idempotencyKey, { orderStatus: 'INUSE', profileState: 'Enabled' });

    const [shown] = await list(app);
    expect(shown).toMatchObject({ id, status: 'REQUESTED', needs: 'decide', reason: 'Trip cancelled', choices: [] });
    expect(shown!.cards.map((c) => [c.label, c.sku, c.certain, c.paidMyr])).toEqual([
      ['Card 1 of 2', 'WEB-CN-DAY-1GB-03D', true, '14.88'],
      ['Card 1 of 1', 'WEB-CN-DAY-UNL-04D', true, '73.08'],
    ]);
    expect((await app.admin.get(`refunds/${id}/usage`).expect(200)).body).toEqual([
      { cardId: first!.id, usage: 'unused', paidMyr: '14.88', defaultMyr: '14.88' },
      { cardId: third!.id, usage: 'used', paidMyr: '73.08', defaultMyr: null },
    ]);

    await app.admin.post(`refunds/${id}/approve`, { amounts: {} }).expect(400); // not without what the admin saw
    const missing = await approveRefund(app.admin, id, 409);
    expect(missing.body.message).toBe(`Card ${third!.id} is used: enter the amount`);
    await approveRefund(app.admin, id, 204, { [third!.id]: '20.00' });

    expect(await statuses()).toEqual(['REFUNDED', 'DELIVERED', 'REFUNDED']);
    expect(await list(app)).toEqual([]); // nothing waits any more
    expect((await list(app, '?show=all')).map((r) => [r.status, r.needs, r.cards.map((c) => c.buyerRefundMyr)])).toEqual([
      ['APPROVED', null, ['14.88', '20.00']],
    ]);
    // 12.18 x 4.00
    expect(await ledger()).toEqual([
      'Buyer Refund MYR -14.88 = MYR -14.88',
      'Buyer Refund MYR -20.00 = MYR -20.00',
      'eSIM cost USD -12.18 = MYR -48.72',
      cost,
      cost,
    ]);
  });

  it('refuses an approval when an eSIM was used after the admin looked', async () => {
    const app = await start();
    const page = await website(app);
    await bringEsims(app);
    const [first] = await cards();
    const { id } = (await app.askRefund(page, { requestId: 'R1', cards: [first!.id] }).expect(200)).body;
    const looked = (await app.admin.get(`refunds/${id}/usage`).expect(200)).body;
    expect(looked).toEqual([{ cardId: first!.id, usage: 'unused', paidMyr: '14.88', defaultMyr: '14.88' }]);
    provider.statuses.set(first!.attempts[0]!.idempotencyKey, { orderStatus: 'INUSE', profileState: 'Enabled' });

    const refused = await app.admin
      .post(`refunds/${id}/approve`, { amounts: { [first!.id]: '14.88' }, seen: { [first!.id]: 'unused' } })
      .expect(409);

    expect(refused.body.message).toBe(`Card ${first!.id} has been used since you looked: look again`);
    expect(provider.sales.size).toBe(2);
    expect([await statuses(), await ledger()]).toEqual([['DELIVERED', 'DELIVERED'], [cost, cost]]);
  });

  it('rejects a refund, and the card goes on', async () => {
    const app = await start();
    const page = await website(app);
    await bringEsims(app);
    const { id } = (await app.askRefund(page, { requestId: 'R1', cards: [(await cards())[0]!.id] }).expect(200)).body;

    await app.admin.post(`refunds/${id}/reject`).expect(204);
    await app.admin.post(`refunds/${id}/reject`).expect(409);

    expect((await list(app, '?show=all')).map((r) => [r.status, r.needs])).toEqual([['REJECTED', null]]);
    expect((await app.orderPage(page)).body.cards.map((c: { status: string }) => c.status)).toEqual(['ready', 'ready']);
  });

  it('opens a refund of a website order', async () => {
    const app = await start();
    await website(app);
    const card = (await cards())[0]!.id;

    const { id } = (await app.admin.post(`orders/${await orderId()}/refunds`, { requestId: 'A1', cards: [card], reason: 'We cannot supply it' }).expect(200)).body;
    const again = await app.admin.post(`orders/${await orderId()}/refunds`, { requestId: 'A2', cards: [card] });

    expect(again.status).toBe(409);
    await app.admin.post(`orders/${await orderId()}/refunds`, { requestId: 'A3', cards: [card, card] }).expect(400);
    expect((await order(app)).cardDetails.map((c) => [c.refund, c.canRefund])).toEqual([['held', false], [null, true]]);
    expect((await order(app)).refunds.map((r) => r.id)).toEqual([id]);
  });

  it('leaves the decision on a Shopee refund to its seller center, and confirms which card it was for', async () => {
    const app = await start();
    await shopee(app);
    await bringEsims(app);
    await shopee(app, [refund()]);
    const [first, second] = await cards();

    const [waiting] = await list(app);
    expect(waiting).toMatchObject({ needs: 'seller-center', totalMyr: '14.88', cards: [{ cardId: first!.id, certain: false }] });
    expect(waiting!.choices.map((c) => [c.cardId, c.label])).toEqual([[first!.id, 'Card 1 of 2'], [second!.id, 'Card 2 of 2']]);
    await app.admin.post(`refunds/${waiting!.id}/approve`, { seen: {} }).expect(409);
    await app.admin.post(`refunds/${waiting!.id}/reject`).expect(409);
    // Of both: it could be for either.
    provider.statuses.set(second!.attempts[0]!.idempotencyKey, { orderStatus: 'INUSE', profileState: 'Enabled' });
    expect((await app.admin.get(`refunds/${waiting!.id}/usage`).expect(200)).body.map((c: { cardId: string; usage: string }) => [c.cardId, c.usage])).toEqual([
      [first!.id, 'unused'],
      [second!.id, 'used'],
    ]);

    await shopee(app, [refund({ status: 'APPROVED' })]);
    expect((await list(app)).map((r) => r.needs)).toEqual(['confirm-card']);
    await app.admin.post(`refunds/${waiting!.id}/confirm`, { cards: [first!.id, second!.id] }).expect(409);
    await app.admin.post(`refunds/${waiting!.id}/confirm`, { cards: [second!.id] }).expect(204);

    expect(await statuses()).toEqual(['DELIVERED', 'REFUNDED']);
    expect(await list(app)).toEqual([]);
    const { body } = await app.admin.get(`refunds/${waiting!.id}`).expect(200);
    expect([body.needs, body.choices, body.cards.map((c: { cardId: string }) => c.cardId)]).toEqual([null, [], [second!.id]]);
  });

  it('follows the provider\'s money back: not requested, waiting, recorded', async () => {
    const app = await start();
    const page = await website(app);
    await bringEsims(app);
    const [first] = await cards();
    const { id } = (await app.askRefund(page, { requestId: 'R1', cards: [first!.id] }).expect(200)).body;
    expect(await providerRefunds(app)).toEqual([]);
    await approveRefund(app.admin, id, 204);

    const [row] = await providerRefunds(app);
    expect(row).toEqual({
      kind: 'refund',
      id: expect.any(String),
      order: { id: await orderId(), externalOrderId: 'W1003', channel: 'WEBSITE', shopCode: 'WEB' },
      placedAt: '2026-01-15T03:58:00.000Z',
      label: 'Card 1 of 2',
      plan: 'China 1GB/Day · 3 Days',
      providerOrderNo: first!.attempts[0]!.providerOrderNo,
      iccid: first!.iccid,
      costUsd: '2.48',
      state: 'not requested',
      amountUsd: null,
    });
    const state = async () => (await providerRefunds(app)).map((r) => [r.state, r.amountUsd]);
    await app.admin.post(`provider-refunds/${row!.id}/requested`).expect(204);
    expect(await state()).toEqual([['waiting', null]]);
    await app.admin.post(`provider-refunds/${row!.id}/amount`, { usd: 'lots' }).expect(409);
    await app.admin.post(`provider-refunds/${row!.id}/amount`, { usd: '0' }).expect(204);
    expect(await state()).toEqual([['recorded', '0.00']]);
    await app.admin.post(`provider-refunds/${row!.id}/amount`, { usd: '2.48' }).expect(204);
    expect(await state()).toEqual([['recorded', '2.48']]);
    expect(await ledger()).toEqual(['Buyer Refund MYR -14.88 = MYR -14.88', 'Provider Refund USD 2.48 = MYR 9.92', cost, cost]);
  });

  it("records the provider's money back for an extra eSIM", async () => {
    const app = await start();
    const page = await website(app, { ...twoCards, items: [{ ...twoCards.items[0]!, quantity: 1 }], totalPaidMyr: '14.88' });
    await app.purchases();
    const [card] = await cards();
    const { id } = (await app.askRefund(page, { requestId: 'R1', cards: [card!.id] }).expect(200)).body;
    await app.approveRefund(id);
    const key = card!.attempts[0]!.idempotencyKey;
    await app.notify(provider.failedWebhook(key, '5044'));
    await app.notify(provider.issuedWebhook(key)); // it succeeded after all

    const [row] = await providerRefunds(app);
    const { iccid } = provider.sales.get(key)!;
    expect(row).toMatchObject({ kind: 'extra', id: card!.attempts[0]!.id, iccid, costUsd: '2.48', state: 'not requested' });

    // Installed after all, in a notice that names no order: known by its ICCID, and nothing to do.
    const { sign: _, ...notice } = JSON.parse(provider.profileWebhook(key, 'Installed', '2026-01-15T05:00:00Z'));
    delete notice.data.data[0].iccidOrderList;
    await app.notify(signed(notice));
    expect(await db.inboundEvent.findMany({ where: { processedAt: null } })).toEqual([]);
    await app.admin.post(`extra-esims/${row!.id}/requested`).expect(204);
    expect((await providerRefunds(app)).map((r) => r.state)).toEqual(['waiting']);
    await app.admin.post(`extra-esims/${row!.id}/amount`, { usd: '1.00' }).expect(204);

    expect((await providerRefunds(app)).map((r) => [r.state, r.amountUsd])).toEqual([['recorded', '1.00']]);
    expect(await ledger()).toEqual(['Buyer Refund MYR -14.88 = MYR -14.88', 'Provider Refund USD 1.00 = MYR 4.00', cost]);
  });
});
