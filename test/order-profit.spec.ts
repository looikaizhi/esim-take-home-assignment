import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelSettlement } from '../src/finance/channel-settlement.js';
import type { OrderProfit } from '../src/finance/order-profit.js';
import type { ChannelOrder } from '../src/orders/channel-order.js';
import type { ChannelRefund } from '../src/refunds/channel-refund.js';
import { Decimal } from '../src/shared/money.js';
import { china, seedChina } from './support/catalogue.js';
import { useTestDatabase } from './support/database.js';
import { FakeProvider } from './support/fake-provider.js';
import { cardsOf, MINUTE, oneCard, startFlow } from './support/flow.js';
import { logIn } from './support/admin.js';
import { signal } from './support/signal.js';
import { assertInvariants } from './support/invariants.js';
import { paid, startMarketplace, unpaid } from './support/marketplace.js';

const db = useTestDatabase();
let provider: FakeProvider;
const start = () => startMarketplace(db, provider);
type App = Awaited<ReturnType<typeof start>>;
const DAY = 24 * 60 * MINUTE;

// The design's worked example: a card sells at RM 60 and costs USD 10 x 4.00 = RM 40.
beforeEach(async () => {
  provider = new FakeProvider();
  await seedChina(db);
  await db.providerProduct.update({ where: { productCode: china.dayPass1Gb3Days }, data: { netPriceUsd: '10.00' } });
});
afterEach(() => assertInvariants(db, provider));

type Where = 'SHOPEE' | 'LAZADA' | 'WEBSITE';
const shopOf = { SHOPEE: 'SP1', LAZADA: 'LZ1', WEBSITE: 'WEB' };
const ID = '260115ABC';

const marketplaceOrder = (where: Where, quantity: number, change: Partial<ChannelOrder> = {}) =>
  paid({
    buyerPaidMyr: new Decimal(60 * quantity),
    items: [{ externalItemId: '1', sku: `${shopOf[where]}-CN-DAY-1GB-03D`, quantity, unitPriceMyr: new Decimal('60.00') }],
    ...change,
  });
const refunded = (quantity: number, totalMyr: string | null): ChannelRefund => ({
  externalRefundId: 'R1',
  status: 'APPROVED',
  reason: null,
  totalMyr: totalMyr === null ? null : new Decimal(totalMyr),
  requestedAt: new Date('2026-01-15T03:59:30Z'),
  items: [{ externalItemId: '1', quantity }],
});

/** The platform reports this order, pushes, and we act on it. */
async function reports(app: App, where: Where, order: ChannelOrder, refunds: ChannelRefund[] = []) {
  await app.platformHas(shopOf[where], order, app.clock.now(), refunds);
  await app.pushed(shopOf[where], order.externalOrderId);
}
/** A paid order of this many cards. On the website, returns its page. */
async function place(app: App, where: Where, quantity: number): Promise<string> {
  if (where !== 'WEBSITE') {
    await reports(app, where, marketplaceOrder(where, quantity));
    return '';
  }
  const items = [{ ...oneCard.items[0]!, quantity, unitPriceMyr: '60.00' }];
  return (await app.placeOrder({ ...oneCard, totalPaidMyr: `${60 * quantity}.00`, items }).expect(200)).body.orderPage;
}
async function bringEsims(app: App) {
  await app.purchases();
  for (const key of provider.sales.keys()) await app.notify(provider.issuedWebhook(key));
  await app.deliveries();
}
/** An order whose cards are all delivered. */
async function delivered(app: App, where: Where, quantity: number): Promise<string> {
  const page = await place(app, where, quantity);
  await bringEsims(app);
  return page;
}
/** The platform's money for the order: each [id, label, amount] so far. */
async function settles(app: App, where: Where, money: [string, string, string][], complete = true) {
  const settlement: ChannelSettlement = {
    entries: money.map(([id, label, amount]) => ({ id, label, amountMyr: new Decimal(amount), at: app.clock.now() })),
    complete,
  };
  const shop = await db.shop.findUniqueOrThrow({ where: { code: shopOf[where] } });
  app.marketplace(where).settle(shop, ID, settlement);
}
/** The next day, so settlements are read again. */
async function nextDay(app: App) {
  app.clock.advance(DAY);
  await app.settlements();
}
const cards = () => cardsOf(db);
const profit = async (app: App) => app.profits.of((await db.order.findFirstOrThrow()).id);
/** The profit, and whether it is estimated. */
async function shown(app: App) {
  const p = (await profit(app))!;
  return [p.profitMyr, p.estimated ? 'estimated' : 'settled'];
}
const row = (e: OrderProfit['entries'][number]) => [e.source, e.label, e.amount, e.currency, e.fxRate, e.amountMyr];
const channel = (label: string, amount: string) => ['CHANNEL', label, amount, 'MYR', null, amount];
const cost = ['PROVIDER_COST', 'eSIM cost', '-10.00', 'USD', '4.00', '-40.00'];
const credit = (usd: string, myr: string) => ['PROVIDER_CREDIT', 'Provider Refund', usd, 'USD', '4.00', myr];
const sorted = (rows: unknown[][]) => rows.map((r) => r.join(' | ')).sort();

describe('the profit of an order', () => {
  const cases = [
    { what: 'refunded before use, the provider returns all', quantity: 1, used: false, usd: '10.00', back: credit('10.00', '40.00') },
    { what: 'refunded after use, the provider returns USD 3', quantity: 1, used: true, usd: '3.00', back: credit('3.00', '12.00') },
    { what: '1 of 3 refunded, the provider returns all for it', quantity: 3, used: false, usd: '10.00', back: credit('10.00', '40.00') },
  ] as const;
  const [one, , three] = cases;
  const lazada = (price: string, fees: string): [string, string, string][] => [
    ['t1', 'Item price', price],
    ['t2', 'Fees', fees],
    ['t3', 'Item price returned', '-60.00'],
    ['t4', 'Fees returned', '4.80'],
  ];
  const ofLazada = (price: string, fees: string) => lazada(price, fees).map(([, label, amount]) => channel(label, amount));

  it.each([
    // Shopee keeps RM 6 of each RM 60, and gives it back with the refund: 54.00 a card.
    { where: 'SHOPEE', ...one, money: [['escrow', 'Escrow', '0.00']], rows: [channel('Escrow', '0.00')], is: '0.00' },
    { where: 'SHOPEE', ...cases[1], money: [['escrow', 'Escrow', '0.00']], rows: [channel('Escrow', '0.00')], is: '-28.00' },
    { where: 'SHOPEE', ...three, money: [['escrow', 'Escrow', '108.00']], rows: [channel('Escrow', '108.00')], is: '28.00' },
    // Lazada keeps RM 4.80 of each RM 60, and gives it back too.
    { where: 'LAZADA', ...one, money: lazada('60.00', '-4.80'), rows: ofLazada('60.00', '-4.80'), is: '0.00' },
    { where: 'LAZADA', ...cases[1], money: lazada('60.00', '-4.80'), rows: ofLazada('60.00', '-4.80'), is: '-28.00' },
    { where: 'LAZADA', ...three, money: lazada('180.00', '-14.40'), rows: ofLazada('180.00', '-14.40'), is: '30.40' },
    // The website's gateway keeps its 3%, RM 1.80 of each RM 60, whatever happens.
    { where: 'WEBSITE', ...one, money: [], rows: [channel('Buyer paid', '60.00'), channel('Gateway fee', '-1.80'), channel('Buyer Refund', '-60.00')], is: '-1.80' },
    { where: 'WEBSITE', ...cases[1], money: [], rows: [channel('Buyer paid', '60.00'), channel('Gateway fee', '-1.80'), channel('Buyer Refund', '-60.00')], is: '-29.80' },
    { where: 'WEBSITE', ...three, money: [], rows: [channel('Buyer paid', '180.00'), channel('Gateway fee', '-5.40'), channel('Buyer Refund', '-60.00')], is: '34.60' },
  ] as const)('is RM $is on $where when $what', async ({ where, quantity, used, usd, back, money, rows, is }) => {
    const app = await start();
    const page = await delivered(app, where, quantity);
    const [first] = await cards();
    if (used) provider.statuses.set(first!.attempts[0]!.idempotencyKey, { orderStatus: 'INUSE', profileState: 'Enabled' });

    if (where === 'WEBSITE') {
      const { id } = (await app.askRefund(page, { requestId: 'R1', cards: [first!.id] }).expect(200)).body;
      await app.approveRefund(id, used ? { [first!.id]: '60.00' } : {});
    } else {
      await reports(app, where, marketplaceOrder(where, quantity), [refunded(1, '60.00')]);
      if (quantity > 1) await app.channelRefunds.confirm((await db.refundCase.findFirstOrThrow()).id, [first!.id]);
      await settles(app, where, money.map(([id, label, amount]) => [id, label, amount]));
      await app.settlements();
    }
    await app.providerRefunds.record((await db.refundItem.findFirstOrThrow()).id, usd);

    const p = (await profit(app))!;
    // Every row, and not only the total: with no rows at all the profit would be 0.00 too.
    expect(sorted(p.entries.map(row))).toEqual(sorted([...rows, ...Array.from({ length: quantity }, () => cost), back]));
    expect([p.profitMyr, p.estimated, p.estimates, p.awaitedProviderRefunds]).toEqual([is, false, [], []]);
    const of = (source: string) => p.entries.filter((e) => e.source === source).map((e) => e.cardId).sort();
    expect(of('PROVIDER_COST')).toEqual((await cards()).map((c) => c.id).sort()); // each its own
    expect(of('PROVIDER_CREDIT')).toEqual([first!.id]);
    expect(p.entries.every((entry) => entry.counted)).toBe(true);
  });

  it('is nothing for an order that is not paid', async () => {
    const app = await start();
    await reports(app, 'SHOPEE', unpaid());
    expect(await profit(app)).toBeNull();
  });

  it('shows the exact rate each amount was converted at', async () => {
    const app = await start();
    await place(app, 'WEBSITE', 1);
    await db.providerOrder.updateMany({ data: { fxRate: '4.4321' } }); // suppose it was bought at this rate
    await bringEsims(app);

    const p = (await profit(app))!;
    expect(p.entries.map(row)).toContainEqual(['PROVIDER_COST', 'eSIM cost', '-10.00', 'USD', '4.4321', '-44.32']);
    expect(p.profitMyr).toBe('13.88'); // 60 - 1.80 - 44.32
  });

  it("counts the website's income once, less the gateway's fee, when an order is sent twice", async () => {
    const app = await start();
    await Promise.all([app.placeOrder(oneCard).expect(200), app.placeOrder(oneCard).expect(200)]);
    await app.placeOrder(oneCard).expect(200);

    // 3% of 14.88 is 0.4464
    expect((await db.financeEntry.findMany({ orderBy: { label: 'asc' } })).map((e) => [e.label, e.amountMyr.toFixed(2), e.occurredAt.toISOString()])).toEqual([
      ['Buyer paid', '14.88', '2026-01-15T03:59:00.000Z'],
      ['Gateway fee', '-0.45', '2026-01-15T03:59:00.000Z'],
    ]);
  });
});

describe('before a platform has settled', () => {
  it.each([
    ['SHOPEE', '9.20'], // 60 x 0.82 - 40
    ['LAZADA', '15.20'], // 60 x 0.92 - 40
  ] as const)('%s profit is estimated with its fee rate', async (where, is) => {
    const app = await start();
    await delivered(app, where, 1);
    await app.settlements();

    expect(await shown(app)).toEqual([is, 'estimated']);
    expect((await profit(app))!.estimates).toEqual([
      { label: 'Income after fees', cardId: null, amountMyr: where === 'SHOPEE' ? '49.20' : '55.20' },
    ]);
    expect(await db.financeEntry.count()).toBe(1); // an estimate is never stored
  });

  it('stays estimated until all of the money has come, when it comes in parts', async () => {
    const app = await start();
    await delivered(app, 'LAZADA', 1);

    await settles(app, 'LAZADA', [['t1', 'Item price', '60.00']], false);
    await app.settlements();
    expect(await shown(app)).toEqual(['15.20', 'estimated']);
    // What has come is shown, but does not count yet.
    expect((await profit(app))!.entries.map((e) => [e.label, e.counted])).toEqual([['eSIM cost', true], ['Item price', false]]);

    await settles(app, 'LAZADA', [['t1', 'Item price', '60.00'], ['t2', 'Fees', '-5.00']]);
    await nextDay(app);
    expect(await shown(app)).toEqual(['15.00', 'settled']);
  });

  it('is estimated less what the buyer got back, or the price of the card when the platform does not say', async () => {
    const app = await start();
    await delivered(app, 'SHOPEE', 3);
    const [first] = await cards();

    await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 3), [refunded(1, null)]);
    expect(await shown(app)).toEqual(['-21.60', 'estimated']); // (180 - 60) x 0.82 - 120
    await app.channelRefunds.confirm((await db.refundCase.findFirstOrThrow()).id, [first!.id]);
    await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 3), [refunded(1, '25.00')]);

    expect(await shown(app)).toEqual(['7.10', 'estimated']); // (180 - 25) x 0.82 - 120
  });

  it('is estimated without a refund that is only requested', async () => {
    const app = await start();
    await delivered(app, 'SHOPEE', 1);
    await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 1), [{ ...refunded(1, '60.00'), status: 'REQUESTED' }]);

    expect(await shown(app)).toEqual(['9.20', 'estimated']);
  });

  it('loses the cost of an order that is cancelled after it was bought', async () => {
    const app = await start();
    await delivered(app, 'SHOPEE', 1);
    await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 1, { status: 'CANCELLED' }));

    expect(await shown(app)).toEqual(['-40.00', 'estimated']);
    await settles(app, 'SHOPEE', []);
    await app.settlements();
    expect(await shown(app)).toEqual(['-40.00', 'settled']);
  });
});

describe('while a card is still to be bought', () => {
  it('its expected cost is taken off, and the profit is estimated', async () => {
    const app = await start();
    await place(app, 'WEBSITE', 2);
    const expected = async () => (await profit(app))!.estimates.map((e) => [e.label, e.amountMyr]);

    expect(await shown(app)).toEqual(['36.40', 'estimated']); // 120 - 3.60 - 80
    expect(await expected()).toEqual([['eSIM cost', '-40.00'], ['eSIM cost', '-40.00']]);
    provider.script.push(async () => ({ kind: 'rejected', code: '4010' }));
    await app.purchases(); // one fails, the other is on its way
    expect((await cards()).map((c) => c.status)).toEqual(['FAILED', 'PURCHASING']);
    expect(await shown(app)).toEqual(['36.40', 'estimated']);

    await app.admin.retryAfterTopUp();
    await bringEsims(app);
    expect(await shown(app)).toEqual(['36.40', 'settled']);
    expect(await expected()).toEqual([]);
  });

  it('a card refunded instead costs nothing', async () => {
    const app = await start();
    const page = await place(app, 'WEBSITE', 2);
    const [first] = await cards();
    const { id } = (await app.askRefund(page, { requestId: 'R1', cards: [first!.id] }).expect(200)).body;
    await app.approveRefund(id);
    await bringEsims(app);

    expect(await shown(app)).toEqual(['16.40', 'settled']); // 120 - 3.60 - 60 - 40
  });

  it('a card held for a refund the platform approved is not expected to cost anything', async () => {
    const app = await start();
    await place(app, 'SHOPEE', 3);
    await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 3), [refunded(1, '60.00')]);

    expect(await shown(app)).toEqual(['18.40', 'estimated']); // (180 - 60) x 0.82 - 80
  });

  it('a refunded card already on its way is still expected to cost', async () => {
    const app = await start();
    await place(app, 'SHOPEE', 1);
    await app.purchases();
    await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 1), [refunded(1, '60.00')]);
    expect(await shown(app)).toEqual(['-40.00', 'estimated']);
    await bringEsims(app);

    expect(await shown(app)).toEqual(['-40.00', 'estimated']); // not settled yet
  });

  it('the profit is estimated even when the platform has settled', async () => {
    const app = await start();
    await place(app, 'SHOPEE', 2);
    provider.script.push(async () => ({ kind: 'rejected', code: '4010' }));
    await bringEsims(app);
    await settles(app, 'SHOPEE', [['escrow', 'Escrow', '100.00']]);
    await app.settlements();

    expect(await shown(app)).toEqual(['20.00', 'estimated']); // 100 - 40 - 40
  });

  it('it is estimated too when we do not know what the card is', async () => {
    const app = await start();
    const order = marketplaceOrder('SHOPEE', 1);
    await reports(app, 'SHOPEE', { ...order, items: [{ ...order.items[0]!, sku: 'SP1-UNKNOWN' }] });

    expect(await shown(app)).toEqual(['49.20', 'estimated']); // 60 x 0.82, its cost unknown
    expect((await profit(app))!.estimates).toContainEqual({ label: 'eSIM cost', cardId: (await cards())[0]!.id, amountMyr: null });
  });
});

describe('a refund before the first settlement', () => {
  // A full refund: RM 60 back, so the escrow is 0.00 once the platform has caught up, and the
  // profit is 0.00 less USD 10 x 4.00 = -40.00. Estimated meanwhile: (60 - 60) x 0.82 - 40 = -40.00.
  // Before the refund the escrow is RM 60 less the RM 6 fee = 54.00, which would show +14.00.
  const caughtUp = () => sorted([cost, channel('Escrow', '0.00')]);
  const ledger = async (app: App) => sorted((await profit(app))!.entries.map(row));

  it("stays estimated while the first figures read may not include it, until they change", async () => {
    const app = await start();
    await delivered(app, 'SHOPEE', 1);
    await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 1), [refunded(1, '60.00')]);
    await settles(app, 'SHOPEE', [['escrow', 'Escrow', '54.00']]); // the platform has not caught up

    await app.settlements();
    expect(await shown(app)).toEqual(['-40.00', 'estimated']);
    await nextDay(app); // still not
    expect(await shown(app)).toEqual(['-40.00', 'estimated']);
    expect(await ledger(app)).toEqual(sorted([cost, channel('Escrow', '54.00')]));

    await settles(app, 'SHOPEE', [['escrow', 'Escrow', '0.00']]);
    await nextDay(app);
    expect(await shown(app)).toEqual(['-40.00', 'settled']);
    expect(await ledger(app)).toEqual(caughtUp());
  });

  it('stays estimated when a reading started before the refund is saved after it', async () => {
    const app = await start();
    await delivered(app, 'SHOPEE', 1);
    await settles(app, 'SHOPEE', [['escrow', 'Escrow', '54.00']]);
    const chat = app.marketplace('SHOPEE');
    const fetch = chat.fetchSettlement.bind(chat);
    const read = signal();
    const answer = signal();
    vi.spyOn(chat, 'fetchSettlement').mockImplementationOnce(async (shop, orderId) => {
      const settlement = await fetch(shop, orderId);
      read.release();
      await answer.reached;
      return settlement;
    });

    const reading = app.settlements();
    await read.reached;
    await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 1), [refunded(1, '60.00')]);
    answer.release();
    await reading;
    expect(await shown(app)).toEqual(['-40.00', 'estimated']);
    expect(await ledger(app)).toEqual(sorted([cost, channel('Escrow', '54.00')]));

    await settles(app, 'SHOPEE', [['escrow', 'Escrow', '0.00']]);
    await nextDay(app);
    expect(await shown(app)).toEqual(['-40.00', 'settled']);
    expect(await ledger(app)).toEqual(caughtUp());
  });

  it('stays estimated when figures read in part before it are complete after it, but do not count it yet', async () => {
    // Lazada: the item price first, then its commission, then the refund and the commission back.
    const app = await start();
    await delivered(app, 'LAZADA', 1);
    await settles(app, 'LAZADA', [['item', 'Item price', '60.00']], false);
    await app.settlements();
    await reports(app, 'LAZADA', marketplaceOrder('LAZADA', 1), [refunded(1, '60.00')]);
    await settles(app, 'LAZADA', [['item', 'Item price', '60.00'], ['fee', 'Commission', '-6.00']]); // 54.00

    await nextDay(app);
    expect(await shown(app)).toEqual(['-40.00', 'estimated']); // (60 - 60) x 0.92 - 40

    const all: [string, string, string][] = [
      ['item', 'Item price', '60.00'], ['fee', 'Commission', '-6.00'], ['refund', 'Refund', '-60.00'], ['fee-back', 'Commission back', '6.00'],
    ];
    await settles(app, 'LAZADA', all); // 0.00
    await nextDay(app);
    expect(await shown(app)).toEqual(['-40.00', 'settled']);
    expect(await ledger(app)).toEqual(sorted([cost, ...all.map(([, label, amount]) => channel(label, amount))]));
  });
});

describe('a refund after settlement', () => {
  // Two instances of the system side by side, which it does not run (README, "With more time"): fails until several processes are supported.
  it.fails('keeps the corrected escrow when an older settlement response arrives last', async () => {
    const a = await start();
    const b = await startFlow(provider, a.fakes);
    await delivered(a, 'SHOPEE', 1);
    const { id } = await db.order.findFirstOrThrow();
    const attempt = await db.providerOrder.findFirstOrThrow();
    const snapshot = async () => {
      const entries = await db.financeEntry.findMany({ where: { orderId: id }, orderBy: { ref: 'asc' } });
      const { settledAt } = await db.order.findUniqueOrThrow({ where: { id } });
      const admin = await logIn(b.app);
      const { body } = await admin.get(`orders/${id}`).expect(200);
      return {
        rows: entries.map((e) => [e.ref, e.currency, e.amount.toFixed(2), e.amountMyr.toFixed(2)]),
        profit: body.profitMyr, estimated: body.estimated, settledAt,
      };
    };
    const chat = a.marketplace('SHOPEE');
    const fetch = chat.fetchSettlement.bind(chat);
    const amounts: string[] = [];
    const captured = signal();
    const releaseOld = signal();
    vi.spyOn(chat, 'fetchSettlement').mockImplementation(async (shop, orderId) => {
      const value = await fetch(shop, orderId);
      amounts.push(value!.entries[0]!.amountMyr.toFixed(2));
      if (amounts.length === 1) {
        captured.release();
        await releaseOld.reached;
      }
      return value;
    });
    await settles(a, 'SHOPEE', [['escrow', 'Escrow', '54.00']]);
    const old = a.settlements();
    // RM 60 less RM 6 fees, then a full refund. The provider still charged USD 10 x 4.
    const corrected = {
      rows: [[`esim-cost:${attempt.id}`, 'USD', '-10.00', '-40.00'], [`settlement:${id}:escrow`, 'MYR', '0.00', '0.00']],
      profit: '-40.00', estimated: false, settledAt: new Date(a.clock.now().getTime() + MINUTE),
    };
    try {
      await Promise.race([captured.reached, old]);
      expect(amounts).toEqual(['54.00']);
      a.clock.advance(MINUTE);
      await reports(a, 'SHOPEE', marketplaceOrder('SHOPEE', 1), [refunded(1, '60.00')]);
      expect((await cards())[0]!.status).toBe('REFUNDED');
      await settles(a, 'SHOPEE', [['escrow', 'Escrow', '0.00']]);
      await b.settlements();
      expect(await snapshot()).toEqual(corrected); // B's write is visible outside its transaction
      a.clock.advance(MINUTE);
    } finally {
      releaseOld.release();
      await old;
    }
    const afterOld = await snapshot();
    a.clock.advance(DAY);
    await b.settlements(); // replay the exact snapshot still held by Shopee
    expect(amounts).toEqual(['54.00', '0.00', '0.00']);
    expect(await snapshot()).toEqual(corrected);
    expect(afterOld, 'after the older response, before replay').toEqual(corrected);
  });

  async function settled(app: App) {
    await delivered(app, 'SHOPEE', 1);
    await settles(app, 'SHOPEE', [['escrow', 'Escrow', '54.00']]);
    await app.settlements();
    expect(await shown(app)).toEqual(['14.00', 'settled']);
  }
  const escrow = async () =>
    (await db.financeEntry.findMany({ where: { source: 'CHANNEL' } })).map((e) => [e.label, e.amountMyr.toFixed(2)]);

  it("corrects the profit by reading the platform's money again, without counting it twice", async () => {
    const app = await start();
    await settled(app);

    await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 1), [refunded(1, '60.00')]);
    expect(await shown(app)).toEqual(['-40.00', 'estimated']);
    await settles(app, 'SHOPEE', [['escrow', 'Escrow', '0.00']]);
    await nextDay(app);

    expect(await shown(app)).toEqual(['-40.00', 'settled']);
    expect(await escrow()).toEqual([['Escrow', '0.00']]);
  });

  it('keeps reading for 30 days, because the platform can take its time, and once after them', async () => {
    const app = await start();
    await settled(app);
    await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 1), [refunded(1, '60.00')]);
    await nextDay(app); // still the old figure
    expect(await escrow()).toEqual([['Escrow', '54.00']]);
    expect(await shown(app)).toEqual(['-40.00', 'estimated']);

    await settles(app, 'SHOPEE', [['escrow', 'Escrow', '-1.00']]);
    app.clock.advance(28 * DAY);
    await app.settlements(); // day 29
    expect(await shown(app)).toEqual(['-41.00', 'settled']);

    // Corrected after the last reading within the 30 days: the reading once they are over finds it.
    app.clock.advance(DAY / 2);
    await settles(app, 'SHOPEE', [['escrow', 'Escrow', '-2.00']]);
    app.clock.advance(DAY + DAY / 2);
    await app.settlements(); // day 31
    expect([await escrow(), await shown(app)]).toEqual([[['Escrow', '-2.00']], ['-42.00', 'settled']]);

    await settles(app, 'SHOPEE', [['escrow', 'Escrow', '99.00']]);
    await nextDay(app);
    expect(await escrow()).toEqual([['Escrow', '-2.00']]); // read since the 30 days ended: no more
  });

  it.each([
    ['fails', () => Promise.reject(new Error('Shopee is down'))],
    ['answers nothing', () => Promise.resolve(null)],
  ])('reads once after the 30 days again the next day, when that reading %s', async (_, answer) => {
    const app = await start();
    await settled(app);
    await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 1), [refunded(1, '60.00')]);
    await settles(app, 'SHOPEE', [['escrow', 'Escrow', '-1.00']]);
    app.clock.advance(29 * DAY);
    await app.settlements(); // day 29
    await settles(app, 'SHOPEE', [['escrow', 'Escrow', '-2.00']]);
    vi.spyOn(app.marketplace('SHOPEE'), 'fetchSettlement').mockImplementationOnce(answer);

    app.clock.advance(2 * DAY);
    await app.settlements(); // day 31: nothing read
    expect(await escrow()).toEqual([['Escrow', '-1.00']]);
    await nextDay(app);

    expect([await escrow(), await shown(app)]).toEqual([[['Escrow', '-2.00']], ['-42.00', 'settled']]);
  });

  it('is estimated again when figures read after it settled come to more than the buyer kept, until 30 days have passed', async () => {
    const app = await start();
    await settled(app);
    await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 1), [refunded(1, '60.00')]);
    await settles(app, 'SHOPEE', [['escrow', 'Escrow', '0.00']]);
    await nextDay(app);
    expect(await shown(app)).toEqual(['-40.00', 'settled']);
    await nextDay(app); // the same figures again: still settled
    expect(await shown(app)).toEqual(['-40.00', 'settled']);

    // The platform reports the figures from before the refund again: RM 54.00 of the RM 0.00 the buyer kept.
    await settles(app, 'SHOPEE', [['escrow', 'Escrow', '54.00']]);
    await nextDay(app);
    expect(await shown(app)).toEqual(['-40.00', 'estimated']); // (60 - 60) less fees - 40
    expect(provider.calls).toHaveLength(1);
    expect(sorted((await profit(app))!.entries.map(row))).toEqual(sorted([cost, channel('Escrow', '54.00')]));
    expect((await db.order.findFirstOrThrow()).reviewNote).toMatch(/more money than the buyer kept/); // for an admin to look at

    // Correct after all, as a platform-funded voucher would make them: they count once 30 days have passed.
    app.clock.advance(28 * DAY);
    await app.settlements();
    expect(await shown(app)).toEqual(['14.00', 'settled']); // 54 - 40
  });

  it('is settled on figures that never changed, once 30 days have passed', async () => {
    const app = await start();
    await settled(app);
    await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 1), [refunded(1, '0.00')]);
    app.clock.advance(29 * DAY);
    await app.settlements();
    expect((await shown(app))[1]).toBe('estimated');
    await nextDay(app);

    expect(await shown(app)).toEqual(['14.00', 'settled']);
  });

  it('counts a cancellation too, and the money the platform takes back for it', async () => {
    const app = await start();
    await settled(app);
    await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 1, { status: 'CANCELLED' }));
    expect(await shown(app)).toEqual(['-40.00', 'estimated']);

    await settles(app, 'SHOPEE', []);
    await nextDay(app);
    expect(await shown(app)).toEqual(['-40.00', 'settled']);
    expect(await escrow()).toEqual([['Escrow', '0.00']]);
  });

  it('counts when a refund approved before becomes larger', async () => {
    const app = await start();
    await delivered(app, 'SHOPEE', 1);
    await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 1), [refunded(1, '10.00')]);
    await settles(app, 'SHOPEE', [['escrow', 'Escrow', '45.00']]);
    await app.settlements();
    await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 1), [refunded(1, '10.00')]);
    expect(await shown(app)).toEqual(['5.00', 'settled']);

    await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 1), [refunded(1, '60.00')]);

    expect(await shown(app)).toEqual(['-40.00', 'estimated']);
  });

  it.each([3, 31])('doubts figures for 30 days after an approved refund grows, %i days after it was approved', async (days) => {
    const app = await start();
    await delivered(app, 'SHOPEE', 1);
    await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 1), [refunded(1, '10.00')]);
    await settles(app, 'SHOPEE', [['escrow', 'Escrow', '45.00']]);
    await app.settlements();
    expect(await shown(app)).toEqual(['5.00', 'settled']); // 45 - 40

    app.clock.advance(days * DAY);
    await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 1), [refunded(1, '60.00')]);
    const grewAt = app.clock.now();
    app.clock.advance(MINUTE);
    await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 1), [refunded(1, '60.00')]); // the same again: the 30 days stay
    await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 1), [refunded(1, null)]); // its total left out: still 60.00
    const refund = await db.refundCase.findFirstOrThrow();
    expect([refund.buyerRefundMyr?.toFixed(2), refund.totalChangedAt]).toEqual(['60.00', grewAt]);
    expect(await shown(app)).toEqual(['-40.00', 'estimated']); // (60 - 60) less fees - 40
    await app.settlements(); // the platform has not counted it yet: still 45.00
    expect(await shown(app)).toEqual(['-40.00', 'estimated']);

    await settles(app, 'SHOPEE', [['escrow', 'Escrow', '0.00']]);
    await nextDay(app);
    expect(await shown(app)).toEqual(['-40.00', 'settled']);
    expect(provider.calls).toHaveLength(1);
    expect(sorted((await profit(app))!.entries.map(row))).toEqual(sorted([cost, channel('Escrow', '0.00')]));
  });

  it('is not settled again while the platform says that money is still to come', async () => {
    const app = await start();
    await settled(app);
    await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 1), [refunded(1, '60.00')]);
    await settles(app, 'SHOPEE', [['escrow', 'Escrow', '54.00']], false);
    await nextDay(app);

    expect(await shown(app)).toEqual(['-40.00', 'estimated']);
  });
});

describe('reading settlements', () => {
  it('happens once a day for an order, until it is settled', async () => {
    const app = await start();
    await delivered(app, 'SHOPEE', 1);
    const read = vi.spyOn(app.marketplace('SHOPEE'), 'fetchSettlement');
    await app.settlements();
    app.clock.advance(DAY - MINUTE);
    await app.settlements();
    expect(read).toHaveBeenCalledTimes(1);

    await settles(app, 'SHOPEE', [['escrow', 'Escrow', '54.00']]);
    app.clock.advance(MINUTE);
    await app.settlements();
    await nextDay(app);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('goes on with the next order a minute after one that cannot be read, which is read again the next day', async () => {
    const app = await start();
    for (const externalOrderId of ['A', 'B']) {
      await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 1, { externalOrderId }));
    }
    const read = vi.spyOn(app.marketplace('SHOPEE'), 'fetchSettlement').mockRejectedValueOnce(new Error('Platform error'));
    const orders = () => read.mock.calls.map(([, externalOrderId]) => externalOrderId);

    await app.settlements();
    await app.settlements();
    expect(orders()).toEqual(['A']); // a platform that is down is not asked over and over
    app.clock.advance(MINUTE);
    await app.settlements();
    expect(orders()).toEqual(['A', 'B']);
    await nextDay(app);

    expect(orders()).toEqual(['A', 'B', 'A', 'B']);
  });

  it('reads every order, 20 at a time', async () => {
    const app = await start();
    for (let i = 10; i < 31; i++) await reports(app, 'SHOPEE', marketplaceOrder('SHOPEE', 1, { externalOrderId: `S${i}` }));
    const read = vi.spyOn(app.marketplace('SHOPEE'), 'fetchSettlement');
    await app.settlements();
    expect(read).toHaveBeenCalledTimes(20);
    await app.settlements();
    await app.settlements();

    expect(new Set(read.mock.calls.map(([, id]) => id)).size).toBe(21);
    expect(read).toHaveBeenCalledTimes(21);
  });

  it('leaves unpaid and website orders alone', async () => {
    const app = await start();
    await place(app, 'WEBSITE', 1);
    await reports(app, 'SHOPEE', unpaid());
    const read = vi.spyOn(app.marketplace('SHOPEE'), 'fetchSettlement');
    await app.settlements();

    expect(read).not.toHaveBeenCalled();
  });
});

describe('a Provider Refund', () => {
  it('not recorded yet is shown as awaited, and is not the same as 0', async () => {
    const app = await start();
    const page = await delivered(app, 'WEBSITE', 1);
    const [card] = await cards();
    const { id } = (await app.askRefund(page, { requestId: 'R1', cards: [card!.id] }).expect(200)).body;
    expect((await profit(app))!.awaitedProviderRefunds).toEqual([]);
    await app.approveRefund(id);
    const item = (await db.refundItem.findFirstOrThrow()).id;

    expect((await profit(app))!.awaitedProviderRefunds).toEqual([{ cardId: card!.id, state: 'not requested' }]);
    await app.providerRefunds.markRequested(item);
    expect((await profit(app))!.awaitedProviderRefunds).toEqual([{ cardId: card!.id, state: 'waiting' }]);
    expect(await shown(app)).toEqual(['-41.80', 'settled']); // 60 - 1.80 - 60 - 40

    await app.providerRefunds.record(item, '0');
    expect((await profit(app))!.awaitedProviderRefunds).toEqual([]);
    expect(await shown(app)).toEqual(['-41.80', 'settled']);
    await app.providerRefunds.record(item, '3');
    expect(await shown(app)).toEqual(['-29.80', 'settled']);
  });

  it('is awaited for an extra eSIM too, whose cost counts', async () => {
    const app = await start();
    const page = await place(app, 'WEBSITE', 1);
    await app.purchases();
    const [card] = await cards();
    const { id } = (await app.askRefund(page, { requestId: 'R1', cards: [card!.id] }).expect(200)).body;
    await app.approveRefund(id);
    const key = card!.attempts[0]!.idempotencyKey;
    await app.notify(provider.failedWebhook(key, '5044'));
    await app.notify(provider.issuedWebhook(key)); // it succeeded after all

    expect(await shown(app)).toEqual(['-41.80', 'settled']);
    expect((await profit(app))!.awaitedProviderRefunds).toEqual([{ cardId: card!.id, state: 'not requested' }]);
    await app.providerRefunds.recordExtra(card!.attempts[0]!.id, '10.00');

    expect((await profit(app))!.awaitedProviderRefunds).toEqual([]);
    expect(await shown(app)).toEqual(['-1.80', 'settled']);
  });
});
