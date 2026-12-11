import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InvalidRange } from '../src/finance/reports.js';
import type { ChannelOrder } from '../src/orders/channel-order.js';
import type { ChannelRefund } from '../src/refunds/channel-refund.js';
import { Decimal } from '../src/shared/money.js';
import { china, seedProducts } from './support/catalogue.js';
import { useTestDatabase } from './support/database.js';
import { FakeProvider } from './support/fake-provider.js';
import { cardsOf, MINUTE } from './support/flow.js';
import { assertInvariants } from './support/invariants.js';
import { paid, startMarketplace, unpaid } from './support/marketplace.js';

const db = useTestDatabase();
let provider: FakeProvider;
const start = () => startMarketplace(db, provider);
type App = Awaited<ReturnType<typeof start>>;
const DAY = 24 * 60 * MINUTE;
const thailandPlan = 'A-0021-ES-AU-T-ab2-5D/60D-10GB'; // TH-DATA-10GB-05D

// China sells at RM 60 and costs USD 10 x 4.00 = RM 40. Thailand sells at RM 30 and costs RM 20.
beforeEach(async () => {
  provider = new FakeProvider();
  await seedProducts(db, [china.dayPass1Gb3Days, thailandPlan]);
  await db.providerProduct.update({ where: { productCode: china.dayPass1Gb3Days }, data: { netPriceUsd: '10.00' } });
  await db.providerProduct.update({ where: { productCode: thailandPlan }, data: { netPriceUsd: '5.00' } });
});
afterEach(() => assertInvariants(db, provider));

const ID = '260115ABC';
const CN = { sku: 'CN-DAY-1GB-03D', price: '60.00' };
const TH = { sku: 'TH-DATA-10GB-05D', price: '30.00' };
/** An order of this many cards for China, then for Thailand. */
function order(shop: string, china: number, thailand: number, change: Partial<ChannelOrder> = {}): ChannelOrder {
  const items = [{ ...CN, quantity: china }, { ...TH, quantity: thailand }]
    .map(({ sku, price, quantity }, i) => ({ externalItemId: `${i + 1}`, sku: `${shop}-${sku}`, quantity, unitPriceMyr: new Decimal(price) }))
    .filter((item) => item.quantity > 0);
  return paid({ buyerPaidMyr: new Decimal(60 * china + 30 * thailand), items, ...change });
}
const refund = (externalItemId: string, quantity: number, totalMyr: string): ChannelRefund => ({
  externalRefundId: `R${externalItemId}`,
  status: 'APPROVED',
  reason: null,
  totalMyr: new Decimal(totalMyr),
  requestedAt: new Date('2026-01-15T03:59:30Z'),
  items: [{ externalItemId, quantity }],
});
async function reports(app: App, shop: string, order: ChannelOrder, refunds: ChannelRefund[] = []) {
  await app.platformHas(shop, order, app.clock.now(), refunds);
  await app.pushed(shop, order.externalOrderId);
}
async function bringEsims(app: App) {
  await app.purchases();
  for (const key of provider.sales.keys()) await app.notify(provider.issuedWebhook(key));
  await app.deliveries();
}
async function settles(app: App, code: string, amount: string, externalOrderId = ID, complete = true) {
  const shop = await db.shop.findUniqueOrThrow({ where: { code } });
  app.marketplace(shop.channel).settle(shop, externalOrderId, {
    entries: [{ id: 'escrow', label: 'Escrow', amountMyr: new Decimal(amount), at: app.clock.now() }],
    complete,
  });
  app.clock.advance(DAY);
  await app.settlements();
}
/** The same two items, bought on the website. Returns the order's page. */
async function website(app: App): Promise<string> {
  const items = [CN, TH].map(({ sku, price }, i) => ({ itemId: `${i + 1}`, sku: `WEB-${sku}`, quantity: 1, unitPriceMyr: price }));
  const body = { orderId: 'W1', placedAt: '2026-01-15T03:58:00Z', paidAt: '2026-01-15T03:59:00Z', totalPaidMyr: '90.00', items };
  return (await app.placeOrder(body).expect(200)).body.orderPage;
}
async function rows(app: App, from = '2026-01-15', to = '2026-01-15') {
  const { rows, total } = await app.reports.build(from, to);
  return [...rows, { ...total, channel: 'Total', destination: null, type: null }].map((r) => [
    ...(r.channel === 'Total' ? ['Total'] : [`${r.channel} ${r.destination} ${r.type}`]),
    `${r.refundedCards} of ${r.cards}`,
    `${r.refundRatePercent}%`,
    r.profitMyr,
    r.estimated ? 'estimated' : 'settled',
  ]);
}
const orderProfit = async (app: App) => (await app.profits.of((await db.order.findFirstOrThrow()).id))!.profitMyr;

describe('the report', () => {
  it('shares an order with two countries out by their prices, and adds up to the order', async () => {
    const app = await start();
    await reports(app, 'SP1', order('SP1', 1, 1));
    await bringEsims(app);
    await settles(app, 'SP1', '73.81');

    // China: 73.81 x 60 / 90 = 49.2067, less 40. Thailand: the rest, 24.60, less 20.
    expect(await rows(app)).toEqual([
      ['SHOPEE CN DAILY_PACK', '0 of 1', '0.00%', '9.21', 'settled'],
      ['SHOPEE TH DATA_PACK', '0 of 1', '0.00%', '4.60', 'settled'],
      ['Total', '0 of 2', '0.00%', '13.81', 'settled'],
    ]);
    expect(await orderProfit(app)).toBe('13.81');
  });

  it.each([
    // The platform pays for what is left, Thailand, which cost 20.
    ['SP1', 'SHOPEE', '24.60', '4.60', '-35.40'],
    ['LZ1', 'LAZADA', '27.60', '7.60', '-32.40'],
  ])("a refund of one country leaves the other's profit alone (%s)", async (shop, channel, escrow, th, all) => {
    const app = await start();
    await reports(app, shop, order(shop, 1, 1));
    await bringEsims(app);
    await reports(app, shop, order(shop, 1, 1), [refund('1', 1, '60.00')]);
    await settles(app, shop, escrow);

    expect(await rows(app)).toEqual([
      [`${channel} CN DAILY_PACK`, '1 of 1', '100.00%', '-40.00', 'settled'],
      [`${channel} TH DATA_PACK`, '0 of 1', '0.00%', th, 'settled'],
      ['Total', '1 of 2', '50.00%', all, 'settled'],
    ]);
  });

  it("a refund of one country leaves the other's profit alone on the website too, whose refunds have rows of their own", async () => {
    const app = await start();
    const page = await website(app);
    await bringEsims(app);
    const before = await rows(app);
    const [first] = await cardsOf(db);
    const { id } = (await app.askRefund(page, { requestId: 'R1', cards: [first!.id] }).expect(200)).body;
    await app.refunds.approve(id);
    const after = await rows(app);

    // The gateway's 3% of 90.00 is 2.70: 1.80 for China and 0.90 for Thailand, and it is not returned.
    expect(before).toEqual([
      ['WEBSITE CN DAILY_PACK', '0 of 1', '0.00%', '18.20', 'settled'], // 60 - 1.80 - 40
      ['WEBSITE TH DATA_PACK', '0 of 1', '0.00%', '9.10', 'settled'], // 30 - 0.90 - 20
      ['Total', '0 of 2', '0.00%', '27.30', 'settled'],
    ]);
    expect(after).toEqual([
      ['WEBSITE CN DAILY_PACK', '1 of 1', '100.00%', '-41.80', 'settled'], // 60 less
      ['WEBSITE TH DATA_PACK', '0 of 1', '0.00%', '9.10', 'settled'],
      ['Total', '1 of 2', '50.00%', '-32.70', 'settled'],
    ]);
  });

  it('shares out by price again when everything is refunded, even money the platform takes', async () => {
    const app = await start();
    await reports(app, 'SP1', order('SP1', 1, 1));
    await bringEsims(app);
    await reports(app, 'SP1', order('SP1', 1, 1), [refund('1', 1, '60.00'), refund('2', 1, '30.00')]);
    await settles(app, 'SP1', '-1.00');

    // -1.00 x 60 / 90 = -0.67; the rest is -0.33
    expect((await rows(app)).map((r) => r[3])).toEqual(['-40.67', '-20.33', '-61.00']);
  });

  it('shares out by what is left when only part of the price is refunded', async () => {
    const app = await start();
    await reports(app, 'SP1', order('SP1', 1, 1));
    await bringEsims(app);
    await reports(app, 'SP1', order('SP1', 1, 1), [refund('1', 1, '45.00')]);
    await settles(app, 'SP1', '36.00');

    // China has 15 of the 45 left: 36 x 15 / 45 = 12.00, less 40. Thailand 24.00, less 20.
    expect((await rows(app)).map((r) => r[3])).toEqual(['-28.00', '4.00', '-24.00']);
  });

  it('gives a Provider Refund to the country it was for', async () => {
    const app = await start();
    await reports(app, 'SP1', order('SP1', 1, 1));
    await bringEsims(app);
    await reports(app, 'SP1', order('SP1', 1, 1), [refund('2', 1, '30.00')]);
    await app.providerRefunds.record((await db.refundItem.findFirstOrThrow()).id, '5.00');
    await settles(app, 'SP1', '49.20');

    expect((await rows(app)).map((r) => r[3])).toEqual(['9.20', '0.00', '9.20']);
  });

  it('counts the refunded cards among the paid ones, and no order that was cancelled without paying', async () => {
    const app = await start();
    await reports(app, 'SP1', order('SP1', 3, 0));
    await reports(app, 'SP1', order('SP1', 3, 0), [refund('1', 1, '60.00')]); // which of the three is not confirmed
    await reports(app, 'SP1', unpaid({ ...order('SP1', 5, 0), status: 'UNPAID', paidAt: null, externalOrderId: 'UNPAID' }));
    await reports(app, 'SP1', order('SP1', 5, 0, { status: 'CANCELLED', paidAt: null, externalOrderId: 'UNPAID' }));
    await reports(app, 'SP1', order('SP1', 0, 2, { externalOrderId: 'B' }));
    await reports(app, 'SP1', order('SP1', 0, 2, { externalOrderId: 'B', status: 'CANCELLED' }));
    await reports(app, 'SP1', order('SP1', 0, 1, { externalOrderId: 'C' }), [{ ...refund('2', 1, '30.00'), status: 'REQUESTED' }]);

    expect((await rows(app)).map((r) => r.slice(0, 3))).toEqual([
      ['SHOPEE CN DAILY_PACK', '1 of 3', '33.33%'],
      ['SHOPEE TH DATA_PACK', '2 of 3', '66.67%'],
      ['Total', '3 of 6', '50.00%'],
    ]);
  });

  it('marks the rows that hold an estimate, and only those', async () => {
    const app = await start();
    await reports(app, 'SP1', order('SP1', 1, 0, { externalOrderId: 'A' }));
    await reports(app, 'SP1', order('SP1', 1, 0, { externalOrderId: 'B' }));
    await reports(app, 'SP1', order('SP1', 0, 1, { externalOrderId: 'C' }));
    await bringEsims(app);
    await settles(app, 'SP1', '49.20', 'A');
    await settles(app, 'SP1', '24.60', 'C');

    expect(await rows(app)).toEqual([
      ['SHOPEE CN DAILY_PACK', '0 of 2', '0.00%', '18.40', 'estimated'],
      ['SHOPEE TH DATA_PACK', '0 of 1', '0.00%', '4.60', 'settled'],
      ['Total', '0 of 3', '0.00%', '23.00', 'estimated'],
    ]);
  });

  it('estimates with what is expected, not with the part of the money that has come', async () => {
    const app = await start();
    await reports(app, 'SP1', order('SP1', 1, 0));
    await bringEsims(app);
    await settles(app, 'SP1', '10.00', ID, false);

    expect((await rows(app)).at(-1)).toEqual(['Total', '0 of 1', '0.00%', '9.20', 'estimated']); // 60 x 0.82 - 40
  });

  it('has a row for each channel, two shops of one channel together, and cards whose product is unknown apart', async () => {
    const app = await start();
    await website(app);
    await reports(app, 'LZ1', order('LZ1', 1, 0));
    await reports(app, 'SP2', order('SP2', 1, 0));
    const strange = order('SP1', 1, 1);
    await reports(app, 'SP1', { ...strange, items: strange.items.map((item, i) => (i === 0 ? { ...item, sku: 'SP1-WHAT' } : item)) });

    expect((await rows(app)).map((r) => r.slice(0, 2))).toEqual([
      ['SHOPEE CN DAILY_PACK', '0 of 1'],
      ['SHOPEE TH DATA_PACK', '0 of 1'],
      ['SHOPEE null null', '0 of 1'],
      ['LAZADA CN DAILY_PACK', '0 of 1'],
      ['WEBSITE CN DAILY_PACK', '0 of 1'],
      ['WEBSITE TH DATA_PACK', '0 of 1'],
      ['Total', '0 of 6'],
    ]);
  });

  it('is by the Malaysian day an order was placed, and a later refund counts back to it', async () => {
    const app = await start();
    const placed = (externalOrderId: string, at: string) => order('SP1', 1, 0, { externalOrderId, placedAt: new Date(at) });
    await reports(app, 'SP1', placed('JAN', '2026-01-31T15:59:59Z'));
    await reports(app, 'SP1', placed('FEB', '2026-01-31T16:00:00Z')); // 1 February, midnight
    await reports(app, 'SP1', placed('LAST', '2026-02-28T15:59:59Z'));
    await reports(app, 'SP1', placed('MARCH', '2026-02-28T16:00:00Z'));
    app.clock.advance(60 * DAY);
    await reports(app, 'SP1', placed('FEB', '2026-01-31T16:00:00Z'), [refund('1', 1, '60.00')]);

    const total = async (from: string, to: string) => (await rows(app, from, to)).at(-1)!.slice(0, 2);
    expect(await total('2026-01-01', '2026-01-31')).toEqual(['Total', '0 of 1']);
    expect(await total('2026-02-01', '2026-02-28')).toEqual(['Total', '1 of 2']);
    expect(await total('2026-03-01', '2026-03-31')).toEqual(['Total', '0 of 1']);
    expect(await total('2026-01-01', '2026-03-31')).toEqual(['Total', '1 of 4']);
  });

  it('is empty when nothing was sold', async () => {
    const app = await start();
    expect(await rows(app)).toEqual([['Total', '0 of 0', '0.00%', '0.00', 'settled']]);
  });

  it.each([
    ['2026-02-01', '2026-01-31'],
    ['yesterday', '2026-01-31'],
    ['2026-01-01', '2026-13-01'],
    ['2026-02-30', '2026-03-01'],
    ['2026-01-01T00:00:00Z', '2026-01-31'],
  ])('refuses the dates %s to %s', async (from, to) => {
    const app = await start();
    await expect(app.reports.build(from, to)).rejects.toThrow(InvalidRange);
  });
});
