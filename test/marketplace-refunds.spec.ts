import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelOrder } from '../src/orders/channel-order.js';
import type { ChannelRefund } from '../src/refunds/channel-refund.js';
import { RefundRefused } from '../src/refunds/refund-refused.js';
import { Decimal } from '../src/shared/money.js';
import { seedChina } from './support/catalogue.js';
import { useTestDatabase } from './support/database.js';
import { FakeProvider } from './support/fake-provider.js';
import { cardsOf, MINUTE, oneCard as websiteOrder, startFlow } from './support/flow.js';
import { assertInvariants } from './support/invariants.js';
import { logIn } from './support/admin.js';
import { paid, startMarketplace, unpaid } from './support/marketplace.js';
import { signal } from './support/signal.js';

const db = useTestDatabase();
let provider: FakeProvider;
const start = () => startMarketplace(db, provider);
type App = Awaited<ReturnType<typeof start>>;

const ID = '260115ABC';
const item = (shop: string, externalItemId: string, quantity: number) => ({
  externalItemId,
  sku: `${shop}-CN-DAY-1GB-03D`,
  quantity,
  unitPriceMyr: new Decimal('14.88'),
});
// Three cards of one SKU at RM 14.88 each; each costs USD 2.48 x 4.00 = RM 9.92.
const shopee = paid({ buyerPaidMyr: new Decimal('44.64'), items: [item('SP1', '1', 3)] });
const lazada = { ...shopee, items: [item('LZ1', '1', 1), item('LZ1', '2', 1), item('LZ1', '3', 1)] };
const oneCard = paid({ buyerPaidMyr: new Decimal('14.88'), items: [item('SP1', '1', 1)] });

const refund = (change: Partial<ChannelRefund> = {}): ChannelRefund => ({
  externalRefundId: 'R1',
  status: 'REQUESTED',
  reason: 'CHANGE_MIND',
  totalMyr: new Decimal('14.88'),
  requestedAt: new Date('2026-01-15T03:59:30Z'),
  items: [{ externalItemId: '1', quantity: 1 }],
  ...change,
});

/** The platform now reports this, pushes, and we act on it. */
async function reports(app: App, order: ChannelOrder, refunds: ChannelRefund[] = [], shop = 'SP1') {
  await app.platformHas(shop, order, app.clock.now(), refunds);
  await app.pushed(shop, order.externalOrderId);
}
async function bringEsims(app: App) {
  await app.purchases();
  for (const key of provider.sales.keys()) await app.notify(provider.issuedWebhook(key));
}
/** An order whose cards are all delivered. */
async function delivered(app: App, order: ChannelOrder, shop = 'SP1') {
  await reports(app, order, [], shop);
  await bringEsims(app);
  await app.deliveries();
}
/** Three cards: the first delivered, the second bought, the third not bought yet. */
async function oneOfEach(app: App) {
  await reports(app, shopee);
  const last = (await cards())[2]!;
  await db.providerOrder.updateMany({
    where: { esimUnitId: last.id },
    data: { nextRunAt: new Date(app.clock.now().getTime() + MINUTE) },
  });
  await app.purchases();
  await app.notify(provider.issuedWebhook(keyOf((await cards())[0]!)));
  await app.deliveries();
  await app.notify(provider.issuedWebhook(keyOf((await cards())[1]!)));
  app.clock.advance(MINUTE);
}

type Card = Awaited<ReturnType<typeof cardsOf>>[number];
const cards = () => cardsOf(db);
const keyOf = (card: Card) => card.attempts[0]!.idempotencyKey;
const statuses = async () => (await cards()).map((c) => c.status);
/** Each refund, and for each of its cards: which of the order's cards, whether it is certain, and the buyer's money. */
async function saved() {
  const ids = (await cards()).map((c) => c.id);
  const cases = await db.refundCase.findMany({ include: { items: true }, orderBy: { externalRefundId: 'asc' } });
  return cases.map((c) => [
    c.externalRefundId,
    c.status,
    ...c.items
      .filter((i) => i.activeUnitId !== null)
      .map((i) => [ids.indexOf(i.esimUnitId) + 1, i.pickedAt ? 'certain' : 'guess', i.buyerRefundMyr?.toFixed(2) ?? null] as const)
      .sort((a, b) => a[0] - b[0]),
  ]);
}
const caseId = async (externalRefundId = 'R1') =>
  (await db.refundCase.findFirstOrThrow({ where: { externalRefundId } })).id;
const orderRow = () => db.order.findFirstOrThrow();
/** What a Shopee or Lazada refund writes in the ledger: nothing. Its money comes with the settlement. */
const ledger = async () => (await db.financeEntry.findMany()).map((e) => [e.label, e.amountMyr.toFixed(2)]);
const cost = ['eSIM cost', '-9.92'];

beforeEach(async () => {
  provider = new FakeProvider();
  await seedChina(db);
});
afterEach(() => assertInvariants(db, provider));

describe('a refund on Shopee or Lazada', () => {
  it('holds its card while the buyer waits, and lets it go when it is refused or taken back', async () => {
    const app = await start();
    await reports(app, oneCard);

    await reports(app, oneCard, [refund()]);
    await bringEsims(app);
    expect([await statuses(), provider.calls.length]).toEqual([['QUEUED'], 0]);
    expect(await saved()).toEqual([['R1', 'REQUESTED', [1, 'certain', '14.88']]]);
    expect(await db.refundCase.findFirst()).toMatchObject({
      reason: 'CHANGE_MIND',
      requestedAt: new Date('2026-01-15T03:59:30Z'),
      decidedAt: null,
    });

    await reports(app, oneCard, [refund({ status: 'REJECTED' })]);
    await bringEsims(app);
    await app.deliveries();
    expect([await statuses(), provider.calls.length]).toEqual([['DELIVERED'], 1]);
    expect(await saved()).toEqual([['R1', 'REJECTED']]);
    expect((await db.refundCase.findFirstOrThrow()).decidedAt).toEqual(app.clock.now());
  });

  it('stops its card for good once the platform approves it, and leaves the money to the settlement', async () => {
    const app = await start();
    await delivered(app, oneCard);

    await reports(app, oneCard, [refund()]);
    expect(await statuses()).toEqual(['DELIVERED']);
    await reports(app, oneCard, [refund({ status: 'APPROVED' })]);

    expect(await statuses()).toEqual(['REFUNDED']);
    expect(await ledger()).toEqual([cost]);
  });

  it('counts once, and holds one card, when a push and a poll bring it at the same moment', async () => {
    const app = await start();
    await delivered(app, shopee);
    await app.platformHas('SP1', shopee, app.clock.now(), [refund()]);
    await app.push(await db.shop.findUniqueOrThrow({ where: { code: 'SP1' } }), ID);

    await Promise.all([app.marketplaceEvents(), app.polls()]);

    expect(await saved()).toEqual([['R1', 'REQUESTED', [1, 'guess', '14.88']]]);
  });

  it('is not undone by an older reading of it that arrives late', async () => {
    const app = await start();
    await delivered(app, shopee);
    const two = (first: ChannelRefund['status'], second: ChannelRefund['status']) => [
      refund({ status: first }),
      refund({ externalRefundId: 'R2', status: second }),
    ];
    await reports(app, shopee, two('REQUESTED', 'REQUESTED'));
    await reports(app, shopee, two('APPROVED', 'REJECTED'));

    await reports(app, shopee, two('REQUESTED', 'REQUESTED'));
    await reports(app, shopee, two('REJECTED', 'REJECTED'));

    expect(await saved()).toEqual([['R1', 'APPROVED', [1, 'guess', '14.88']], ['R2', 'REJECTED']]);
  });

  it('stays approved when the platform says otherwise later, for an admin to look at', async () => {
    const app = await start();
    await delivered(app, shopee);
    await reports(app, shopee, [refund({ status: 'APPROVED' })]);

    await reports(app, shopee, [refund({ status: 'REJECTED' })]);

    expect(await saved()).toEqual([['R1', 'APPROVED', [1, 'guess', '14.88']]]);
    expect((await orderRow()).reviewNote).toBe('Refund R1 was approved, and is now reported as rejected');
  });

  it('holds a card again when the platform approves it after all', async () => {
    const app = await start();
    await delivered(app, oneCard);
    for (const status of ['REQUESTED', 'REJECTED', 'APPROVED'] as const) await reports(app, oneCard, [refund({ status })]);

    expect(await saved()).toEqual([['R1', 'APPROVED', [1, 'certain', '14.88']]]);
    expect(await statuses()).toEqual(['REFUNDED']);
  });

  it('goes to the card an earlier refund let go, whichever the platform lists first', async () => {
    const app = await start();
    await delivered(app, oneCard);
    await reports(app, oneCard, [refund()]);

    await reports(app, oneCard, [refund({ externalRefundId: 'R2' }), refund({ status: 'REJECTED' })]);

    expect(await saved()).toEqual([['R1', 'REJECTED'], ['R2', 'REQUESTED', [1, 'certain', '14.88']]]);
    expect((await orderRow()).reviewNote).toBeNull();
  });

  it('is nothing on an order that was never paid', async () => {
    const app = await start();
    await reports(app, unpaid(), [refund()]);
    await reports(app, unpaid({ status: 'CANCELLED', channelStatus: 'CANCELLED' }), [refund({ status: 'APPROVED' })]);

    expect([await db.refundCase.count(), await db.esimUnit.count()]).toEqual([0, 0]);
    expect(await orderRow()).toMatchObject({ reviewNote: null, cancelledAt: app.clock.now() });
  });

  it.each([
    ['more cards than the order has left', refund({ items: [{ externalItemId: '1', quantity: 4 }] })],
    ['an item the order does not have', refund({ items: [{ externalItemId: '1', quantity: 3 }, { externalItemId: '9', quantity: 1 }] })],
  ])('for %s holds those there are, and is flagged for an admin', async (_, reported) => {
    const app = await start();
    await delivered(app, shopee);

    await reports(app, shopee, [reported]);

    expect(((await saved())[0] ?? []).slice(2)).toHaveLength(3);
    expect((await orderRow()).reviewNote).toBe('Refund R1 is for cards this order does not have');
  });

  it('follows the platform when it changes how many cards it is for', async () => {
    const app = await start();
    await delivered(app, shopee);
    const of = (quantity: number) => [refund({ items: [{ externalItemId: '1', quantity }] })];

    await reports(app, shopee, of(1));
    await reports(app, shopee, of(3));
    expect(await saved()).toEqual([['R1', 'REQUESTED', [1, 'certain', '4.96'], [2, 'certain', '4.96'], [3, 'certain', '4.96']]]);
    await reports(app, shopee, of(1));

    expect(await saved()).toEqual([['R1', 'REQUESTED', [1, 'guess', '14.88']]]);
  });
});

describe('which card a refund is for', () => {
  it('is first guessed to be one not bought', async () => {
    const app = await start();
    await oneOfEach(app);
    await reports(app, shopee, [refund()]);
    expect(await saved()).toEqual([['R1', 'REQUESTED', [3, 'guess', '14.88']]]);
    await bringEsims(app);
    await app.deliveries();

    expect(await statuses()).toEqual(['DELIVERED', 'DELIVERED', 'QUEUED']);
  });

  it('then one not delivered', async () => {
    const app = await start();
    await oneOfEach(app);
    await app.purchases();
    await app.notify(provider.issuedWebhook(keyOf((await cards())[2]!)));
    await reports(app, shopee, [refund()]);
    expect(await saved()).toEqual([['R1', 'REQUESTED', [2, 'guess', '14.88']]]);
    await app.deliveries();

    expect(await statuses()).toEqual(['DELIVERED', 'ISSUED', 'DELIVERED']);
  });

  it('then one not used, as far as the provider has told us', async () => {
    const app = await start();
    await delivered(app, shopee);
    const keys = (await cards()).map(keyOf);
    await app.notify(provider.orderStatusWebhook(keys[0]!, 'INUSE', '2026-01-15T04:00:00Z'));
    await app.notify(provider.profileWebhook(keys[1]!, 'Installed', '2026-01-15T04:00:00Z'));

    await reports(app, shopee, [refund()]);

    expect(await saved()).toEqual([['R1', 'REQUESTED', [3, 'guess', '14.88']]]);
  });

  it('is certain without an admin when all of them are refunded', async () => {
    const app = await start();
    await delivered(app, shopee);

    await reports(app, shopee, [refund({ status: 'APPROVED', totalMyr: new Decimal('44.64'), items: [{ externalItemId: '1', quantity: 3 }] })]);

    expect(await statuses()).toEqual(['REFUNDED', 'REFUNDED', 'REFUNDED']);
  });

  it('becomes certain when refunds approved one by one leave nothing to choose', async () => {
    const app = await start();
    await delivered(app, shopee);
    const ids = ['R1', 'R2', 'R3'];
    const decided = (approved: number) =>
      ids.map((externalRefundId, i) => refund({ externalRefundId, status: i < approved ? 'APPROVED' : 'REQUESTED' }));

    await reports(app, shopee, decided(2));
    expect(await statuses()).toEqual(['DELIVERED', 'DELIVERED', 'DELIVERED']); // the third can still be refused
    expect((await saved()).map(([, , card]) => card![1])).toEqual(['guess', 'guess', 'guess']);
    await reports(app, shopee, decided(3));

    expect(await statuses()).toEqual(['REFUNDED', 'REFUNDED', 'REFUNDED']);
  });

  it('is only held, never ended or stopped, until an admin confirms it', async () => {
    const app = await start();
    await delivered(app, shopee);
    for (const card of await cards()) {
      provider.statuses.set(keyOf(card), { orderStatus: 'INUSE', profileState: 'Enabled' });
      await app.notify(provider.orderStatusWebhook(keyOf(card), 'INUSE', '2026-01-15T04:00:00Z'));
    }

    await reports(app, shopee, [refund({ status: 'APPROVED' })]);
    await app.stoppedCards();
    expect([await statuses(), provider.terminations]).toEqual([['DELIVERED', 'DELIVERED', 'DELIVERED'], []]);

    const [, second] = await cards();
    await app.channelRefunds.confirm(await caseId(), [second!.id]);
    app.clock.advance(MINUTE);
    await app.stoppedCards();
    expect(await statuses()).toEqual(['DELIVERED', 'REFUNDED', 'DELIVERED']);
    expect(provider.terminations.map((t) => t.iccid)).toEqual([second!.iccid]);
  });

  it('being bought when the platform approves: what comes is held, and delivered if an admin picks another', async () => {
    const app = await start();
    await oneOfEach(app);
    await app.deliveries();
    await app.purchases();
    await reports(app, shopee, [refund({ status: 'APPROVED' })]);
    expect(await saved()).toEqual([['R1', 'APPROVED', [3, 'guess', '14.88']]]);
    const [first, , third] = await cards();
    await app.notify(provider.issuedWebhook(keyOf(third!)));
    await app.deliveries();
    expect(await statuses()).toEqual(['DELIVERED', 'DELIVERED', 'ISSUED']);

    await app.channelRefunds.confirm(await caseId(), [first!.id]);
    await app.deliveries();

    expect(await statuses()).toEqual(['REFUNDED', 'DELIVERED', 'DELIVERED']);
  });

  it('approved and confirmed while its message is being sent: it stays refunded, the other two go out once, and the order ships once', async () => {
    const app = await start();
    await reports(app, shopee);
    await bringEsims(app);
    const chat = app.marketplace('SHOPEE');
    const send = chat.sendEsim.bind(chat);
    const sending = signal();
    const answer = signal();
    vi.spyOn(chat, 'sendEsim').mockImplementationOnce(async (shop, id, card) => {
      await send(shop, id, card); // the buyer has it; the chat's answer is late
      sending.release();
      await answer.reached;
    });

    const delivering = app.deliveries();
    await sending.reached;
    const [first] = await cards();
    expect(first).toMatchObject({ status: 'ISSUED', deliveryStartedAt: app.clock.now() });
    await reports(app, shopee, [refund({ status: 'APPROVED' })]);
    await app.channelRefunds.confirm(await caseId(), [first!.id]);
    answer.release();
    await delivering;

    expect(await statuses()).toEqual(['REFUNDED', 'DELIVERED', 'DELIVERED']);
    expect((await cards())[0]!.deliveredAt).toBeNull();
    expect(chat.messages.map((m) => m.text.split('\n')[0])).toEqual([
      'Your eSIM: Card 1 of 3',
      'Your eSIM: Card 2 of 3',
      'Your eSIM: Card 3 of 3',
    ]);
    expect(chat.shipped).toEqual([{ shopCode: 'SP1', externalOrderId: ID }]);
    expect(provider.sales.size).toBe(3);
    expect(await ledger()).toEqual([cost, cost, cost]);
  });

  async function twoDeliveryWorkers(sequence: 'refund first' | 'second worker first') {
    const a = await start();
    const b = await startFlow(provider, a.fakes);
    await reports(a, shopee);
    await a.purchases();
    const [target, ...siblings] = await cards();
    await a.notify(provider.issuedWebhook(keyOf(target!))); // only card 1 is eligible on either scan

    const chat = a.marketplace('SHOPEE');
    const send = chat.sendEsim.bind(chat);
    const started = [signal(), signal()];
    const answer = signal();
    const t0 = a.clock.now().getTime();
    const minute = () => (a.clock.now().getTime() - t0) / MINUTE;
    const calls: { card: string; minute: number }[] = [];
    const firstCard = 'Card 1 of 3';
    vi.spyOn(chat, 'sendEsim').mockImplementation(async (shop, id, card) => {
      calls.push({ card: card.label, minute: minute() });
      if (card.label === firstCard) {
        started[calls.length - 1]?.release();
        await answer.reached;
      }
      await send(shop, id, card);
    });

    const workerA = a.deliveries();
    let workerB: Promise<void> | undefined;
    let approvedAt: number;
    try {
      await Promise.race([started[0]!.reached, workerA]);
      expect(calls).toEqual([{ card: firstCard, minute: 0 }]);
      expect((await cards())[0]).toMatchObject({ status: 'ISSUED', deliveryStartedAt: a.clock.now() });
      a.clock.advance(MINUTE);
      if (sequence === 'second worker first') {
        workerB = b.deliveries();
        await Promise.race([started[1]!.reached, workerB]);
      }
      a.clock.advance(MINUTE);
      await reports(a, shopee, [refund({ status: 'APPROVED' })]);
      await a.channelRefunds.confirm(await caseId(), [target!.id]);
      expect((await cards())[0]!.status).toBe('REFUNDED');
      approvedAt = minute();
      a.clock.advance(MINUTE);
      if (!workerB) {
        workerB = b.deliveries();
        await Promise.race([started[1]!.reached, workerB]);
      }
    } finally {
      answer.release();
      await Promise.all([workerA, workerB]);
    }
    for (const sibling of siblings) await a.notify(provider.issuedWebhook(keyOf(sibling)));
    await b.deliveries();

    const targetCalls = calls.filter((c) => c.card === firstCard);
    expect(targetCalls.filter((c) => c.minute >= approvedAt)).toEqual([]);
    const siblingCalls = calls.filter((c) => c.card !== firstCard).sort((left, right) => left.card.localeCompare(right.card));
    expect(siblingCalls).toEqual([{ card: 'Card 2 of 3', minute: 3 }, { card: 'Card 3 of 3', minute: 3 }]);
    expect(chat.messages).toHaveLength(calls.length);
    expect(await statuses()).toEqual(['REFUNDED', 'DELIVERED', 'DELIVERED']);
    expect((await cards())[0]!.deliveredAt).toBeNull();
    expect(chat.shipped).toEqual([{ shopCode: 'SP1', externalOrderId: ID }]);
    expect((await orderRow()).shippedAt).toEqual(a.clock.now());
    expect(provider.sales.size).toBe(3);
    expect(await ledger()).toEqual([cost, cost, cost]);
    expect(targetCalls, 'one send while the original worker is still alive').toEqual([{ card: firstCard, minute: 0 }]);
  }
  it('two delivery workers with one send outstanding: refund first', () => twoDeliveryWorkers('refund first'));
  // Two instances of the system side by side, which it does not run (README, "With more time"): fails until several processes are supported.
  it.fails('two delivery workers with one send outstanding: second worker first', () => twoDeliveryWorkers('second worker first'));

  it('not bought, and confirmed: it is cancelled, the other two work, and the order ships', async () => {
    const app = await start();
    await oneOfEach(app);
    await app.deliveries();
    await reports(app, shopee, [refund({ status: 'APPROVED' })]);
    expect((await orderRow()).shippedAt).toBeNull();

    await app.channelRefunds.confirm(await caseId(), [(await cards())[2]!.id]);
    await bringEsims(app);
    await app.deliveries();

    expect(await statuses()).toEqual(['DELIVERED', 'DELIVERED', 'CANCELLED']);
    expect(app.marketplace('SHOPEE').shipped).toEqual([{ shopCode: 'SP1', externalOrderId: ID }]);
    expect(await ledger()).toEqual([cost, cost]);
  });

  it.each([
    ['one row of 3 (Shopee)', 'SP1', shopee, '1'],
    ['three rows of 1 (Lazada)', 'LZ1', lazada, '2'],
  ])('is an admin\'s to change, the same for %s', async (_, shop, order, externalItemId) => {
    const app = await start();
    const asked = refund({ items: [{ externalItemId, quantity: 1 }] });
    await reports(app, order, [], shop);
    await reports(app, order, [asked], shop); // 1 of 3, before any is bought
    await bringEsims(app);
    await app.deliveries();
    expect([await statuses(), provider.calls.length]).toEqual([['QUEUED', 'DELIVERED', 'DELIVERED'], 2]);

    await reports(app, order, [{ ...asked, status: 'APPROVED' }], shop);
    const [, , third] = await cards();
    await app.channelRefunds.confirm(await caseId(), [third!.id]);
    await bringEsims(app);
    await app.deliveries();

    expect(await statuses()).toEqual(['DELIVERED', 'DELIVERED', 'REFUNDED']);
    expect(await saved()).toEqual([['R1', 'APPROVED', [3, 'certain', '14.88']]]);
    const { messages, shipped } = app.marketplace(shop === 'LZ1' ? 'LAZADA' : 'SHOPEE');
    expect(messages.map((m) => m.text.split('\n')[0])).toEqual([
      'Your eSIM: Card 2 of 3',
      'Your eSIM: Card 3 of 3',
      'Your eSIM: Card 1 of 3',
    ]);
    expect(shipped).toHaveLength(1);
    expect(await ledger()).toEqual([cost, cost, cost]);
  });

  it('can be confirmed while the platform is still deciding, and changed until it has', async () => {
    const app = await start();
    await delivered(app, shopee);
    await reports(app, shopee, [refund()]);
    const [first, second] = await cards();

    await app.channelRefunds.confirm(await caseId(), [second!.id]);
    await reports(app, shopee, [refund()]); // the platform says the same again
    expect(await saved()).toEqual([['R1', 'REQUESTED', [2, 'certain', '14.88']]]);
    await app.channelRefunds.confirm(await caseId(), [first!.id]);
    expect(await statuses()).toEqual(['DELIVERED', 'DELIVERED', 'DELIVERED']);
    await reports(app, shopee, [refund({ status: 'APPROVED' })]);

    expect(await statuses()).toEqual(['REFUNDED', 'DELIVERED', 'DELIVERED']);
    await expect(app.channelRefunds.confirm(await caseId(), [second!.id])).rejects.toThrow(RefundRefused);
  });

  it('can be confirmed by an admin when one card is left for it, another refund being certain of the other', async () => {
    const app = await start();
    const admin = await logIn(app.app);
    const two = paid();
    await delivered(app, two);
    await reports(app, two, [refund()]);
    const [first, second] = await cards();
    await admin.post(`refunds/${await caseId()}/confirm`, { cards: [first!.id] }).expect(204);
    await reports(app, two, [refund(), refund({ externalRefundId: 'R2', status: 'APPROVED' })]);

    const path = `refunds/${await caseId('R2')}`;
    const { body } = await admin.get(path).expect(200);
    expect([body.needs, body.choices.map((c: { cardId: string }) => c.cardId)]).toEqual(['confirm-card', [second!.id]]);
    await admin.post(`${path}/confirm`, { cards: [second!.id] }).expect(204);

    expect((await admin.get(path).expect(200)).body.needs).toBeNull();
    expect(await statuses()).toEqual(['DELIVERED', 'REFUNDED']);
    expect([await ledger(), provider.calls.length]).toEqual([[cost, cost], 2]);
  });

  it('stays, once refunded, when the platform adds a card to the refund', async () => {
    const app = await start();
    await delivered(app, shopee);
    await reports(app, shopee, [refund({ status: 'APPROVED' })]);
    const [first, second, third] = (await cards()).map((c) => c.id) as [string, string, string];
    await app.channelRefunds.confirm(await caseId(), [third]);

    await reports(app, shopee, [refund({ status: 'APPROVED', items: [{ externalItemId: '1', quantity: 2 }] })]);
    expect(await saved()).toEqual([['R1', 'APPROVED', [1, 'guess', '7.44'], [3, 'certain', '7.44']]]);
    await expect(app.channelRefunds.confirm(await caseId(), [first, second])).rejects.toThrow(RefundRefused);
    await app.channelRefunds.confirm(await caseId(), [second, third]);

    expect(await statuses()).toEqual(['DELIVERED', 'REFUNDED', 'REFUNDED']);
  });

  it('stays, once confirmed, when the platform asks for one more', async () => {
    const app = await start();
    await delivered(app, shopee);
    await reports(app, shopee, [refund()]);
    await app.channelRefunds.confirm(await caseId(), [(await cards())[2]!.id]);

    await reports(app, shopee, [refund({ items: [{ externalItemId: '1', quantity: 2 }] })]);

    expect(await saved()).toEqual([['R1', 'REQUESTED', [1, 'guess', '7.44'], [3, 'certain', '7.44']]]);
  });

  it('stays, once refunded, even when the platform asks for fewer', async () => {
    const app = await start();
    await delivered(app, shopee);
    const of = (quantity: number) => [refund({ status: 'APPROVED', items: [{ externalItemId: '1', quantity }] })];
    await reports(app, shopee, of(3));

    await reports(app, shopee, of(1));

    expect(await saved()).toEqual([['R1', 'APPROVED', [1, 'certain', '4.96'], [2, 'certain', '4.96'], [3, 'certain', '4.96']]]);
    expect(await statuses()).toEqual(['REFUNDED', 'REFUNDED', 'REFUNDED']);
  });

  it('takes a card another refund only guessed, which gets the card left over', async () => {
    const app = await start();
    await delivered(app, shopee);
    await reports(app, shopee, [refund(), refund({ externalRefundId: 'R2', totalMyr: new Decimal('7.00') })]);
    expect(await saved()).toEqual([['R1', 'REQUESTED', [1, 'guess', '14.88']], ['R2', 'REQUESTED', [2, 'guess', '7.00']]]);
    const [first, second] = await cards();

    await app.channelRefunds.confirm(await caseId('R1'), [second!.id]);

    expect(await saved()).toEqual([['R1', 'REQUESTED', [2, 'certain', '14.88']], ['R2', 'REQUESTED', [1, 'guess', '7.00']]]);
    await expect(app.channelRefunds.confirm(await caseId('R2'), [second!.id])).rejects.toThrow(RefundRefused);
    await app.channelRefunds.confirm(await caseId('R2'), [first!.id]);
    expect(await saved()).toEqual([['R1', 'REQUESTED', [2, 'certain', '14.88']], ['R2', 'REQUESTED', [1, 'certain', '7.00']]]);
  });

  it('cannot be a card that does not fit the refund', async () => {
    const app = await start();
    const mixed = paid({
      items: [item('SP1', '1', 3), { ...item('SP1', '2', 1), sku: 'SP1-CN-DAY-UNL-04D', unitPriceMyr: new Decimal('73.08') }],
    });
    await delivered(app, mixed);
    const own = (await cards()).map((c) => c.id);
    await reports(app, { ...shopee, externalOrderId: 'OTHER' });
    const other = (await cards()).map((c) => c.id).find((id) => !own.includes(id))!;
    await reports(app, mixed, [refund({ items: [{ externalItemId: '1', quantity: 2 }] })]);

    const wrong = [[], [own[0]!], own.slice(0, 3), [own[0]!, own[0]!], [own[0]!, own[3]!], [own[0]!, other], ['wrong', own[0]!]];
    for (const picked of wrong) {
      await expect(app.channelRefunds.confirm(await caseId(), picked)).rejects.toThrow(RefundRefused);
    }
    await reports(app, mixed, [refund({ status: 'REJECTED', items: [{ externalItemId: '1', quantity: 2 }] })]);
    await expect(app.channelRefunds.confirm(await caseId(), own.slice(0, 2))).rejects.toThrow(RefundRefused);
    await bringEsims(app);
  });

  it('is the buyer\'s to say on the website, not an admin\'s', async () => {
    const app = await start();
    const { orderPage } = (await app.placeOrder({ ...websiteOrder, items: [{ ...websiteOrder.items[0]!, quantity: 2 }], totalPaidMyr: '29.76' })).body;
    const [first, second] = await cards();
    const { id } = (await app.askRefund(orderPage, { requestId: 'R1', cards: [first!.id] }).expect(200)).body;

    await expect(app.channelRefunds.confirm(id, [second!.id])).rejects.toThrow(RefundRefused);
  });
});

describe('an order the platform cancels', () => {
  const cancelled = { ...shopee, status: 'CANCELLED', channelStatus: 'CANCELLED' } as const;

  it('refunds every card that is not refunded yet, approves the request still open, and counts none twice', async () => {
    const app = await start();
    await oneOfEach(app);
    await reports(app, shopee, [refund({ status: 'APPROVED', totalMyr: new Decimal('10.00') })]);
    await app.channelRefunds.confirm(await caseId(), [(await cards())[0]!.id]);
    await reports(app, shopee, [
      refund({ status: 'APPROVED', totalMyr: new Decimal('10.00') }),
      refund({ externalRefundId: 'R2' }),
    ]);
    expect(await saved()).toEqual([['R1', 'APPROVED', [1, 'certain', '10.00']], ['R2', 'REQUESTED', [3, 'guess', '14.88']]]);

    await reports(app, cancelled, [refund({ status: 'APPROVED', totalMyr: new Decimal('10.00') }), refund({ externalRefundId: 'R2' })]);
    await db.order.updateMany({ data: { settledAt: app.clock.now() } }); // as if the platform had settled the cancelled order
    await reports(app, cancelled, [refund({ status: 'APPROVED', totalMyr: new Decimal('10.00') }), refund({ externalRefundId: 'R2' })]);
    expect((await orderRow()).settledAt).not.toBeNull(); // read again, the same: nothing to correct
    await reports(app, cancelled, [refund({ status: 'APPROVED', totalMyr: new Decimal('12.00') }), refund({ externalRefundId: 'R2', status: 'REJECTED' }), refund({ externalRefundId: 'R3', status: 'APPROVED' })]);
    expect((await orderRow()).settledAt).toBeNull(); // a total changed: its money is read again
    await bringEsims(app);
    await app.deliveries();

    expect(await statuses()).toEqual(['REFUNDED', 'REFUNDED', 'CANCELLED']);
    expect(await saved()).toEqual([
      ['CANCEL', 'APPROVED', [2, 'certain', '14.88']],
      ['R1', 'APPROVED', [1, 'certain', '12.00']], // its total still follows the platform
      ['R2', 'APPROVED', [3, 'certain', '14.88']],
    ]);
    expect(await orderRow()).toMatchObject({ reviewNote: null, shippedAt: null });
    expect(await ledger()).toEqual([cost, cost]);
  });

  it('keeps the total of a refund the platform approved at the same time', async () => {
    const app = await start();
    await delivered(app, shopee);
    await reports(app, shopee, [refund()]);

    await reports(app, cancelled, [refund({ status: 'APPROVED', totalMyr: new Decimal('10.00') })]);

    expect(await saved()).toEqual([
      ['CANCEL', 'APPROVED', [2, 'certain', '14.88'], [3, 'certain', '14.88']],
      ['R1', 'APPROVED', [1, 'certain', '10.00']],
    ]);
  });

  it('is cancelled even when its refunds cannot be read, which is tried again', async () => {
    const app = await start();
    await reports(app, shopee);
    vi.spyOn(app.marketplace('SHOPEE'), 'fetchRefunds').mockRejectedValueOnce(new Error('Platform error'));

    await reports(app, cancelled);
    await app.purchases();

    expect([await statuses(), provider.calls.length]).toEqual([['CANCELLED', 'CANCELLED', 'CANCELLED'], 0]);
    expect(await db.inboundEvent.count({ where: { processedAt: null, nextRunAt: { not: null } } })).toBe(1);
  });

  it('settles which card an approved refund was for', async () => {
    const app = await start();
    await delivered(app, shopee);
    await reports(app, shopee, [refund({ status: 'APPROVED' })]);

    await reports(app, cancelled, [refund({ status: 'APPROVED' })]);

    expect(await statuses()).toEqual(['REFUNDED', 'REFUNDED', 'REFUNDED']);
    expect((await saved())[0]).toEqual(['CANCEL', 'APPROVED', [2, 'certain', '14.88'], [3, 'certain', '14.88']]);
  });

  it('gives the whole price of a card back, even when a request for part of it was open', async () => {
    const app = await start();
    await delivered(app, oneCard);
    await reports(app, oneCard, [refund({ totalMyr: new Decimal('5.00') })]);

    await reports(app, { ...oneCard, status: 'CANCELLED' }, [refund({ totalMyr: new Decimal('5.00') })]);

    expect(await saved()).toEqual([['R1', 'APPROVED', [1, 'certain', '14.88']]]);
    expect((await db.refundCase.findFirstOrThrow()).buyerRefundMyr!.toFixed(2)).toBe('14.88');
  });

  it('leaves the buyer nothing paid, even after a refund of part of a card was approved', async () => {
    const app = await start();
    await delivered(app, oneCard);
    await reports(app, oneCard, [refund({ status: 'APPROVED', totalMyr: new Decimal('5.00') })]);

    await reports(app, { ...oneCard, status: 'CANCELLED' }, [refund({ status: 'APPROVED', totalMyr: new Decimal('5.00') })]);

    // Nothing kept from the buyer, less the eSIM's cost; with the RM 5.00 alone, 9.88 x 0.82 - 9.92 = -1.82.
    expect(await app.profits.of((await orderRow()).id)).toMatchObject({ profitMyr: '-9.92', estimated: true });
    expect([await ledger(), provider.calls.length]).toEqual([[cost], 1]);
  });

  it('shares what the platform kept by price in the report, as nothing is left of either card', async () => {
    const app = await start();
    const twoPlans = paid({
      buyerPaidMyr: new Decimal('42.72'),
      items: [item('SP1', '1', 1), { externalItemId: '2', sku: 'SP1-CN-DATA-5GB-03D', quantity: 1, unitPriceMyr: new Decimal('27.84') }],
    });
    await delivered(app, twoPlans);
    await reports(app, twoPlans, [refund({ status: 'APPROVED', totalMyr: new Decimal('5.00') })]);
    await reports(app, { ...twoPlans, status: 'CANCELLED' }, [refund({ status: 'APPROVED', totalMyr: new Decimal('5.00') })]);
    const shop = await db.shop.findUniqueOrThrow({ where: { code: 'SP1' } });
    app.marketplace('SHOPEE').settle(shop, ID, { entries: [{ id: 'escrow', label: 'Escrow', amountMyr: new Decimal('-0.30'), at: app.clock.now() }], complete: true });
    await app.settlements();

    // -0.30 by 14.88 : 27.84 is -0.10 and -0.20; the costs are 2.48 and 4.64 x 4.00.
    const { rows, total } = await app.reports.build('2026-01-15', '2026-01-15');
    expect(rows.map((r) => [r.type, r.profitMyr])).toEqual([
      ['DAILY_PACK', '-10.02'],
      ['DATA_PACK', '-18.76'],
    ]);
    expect([total.profitMyr, total.estimated]).toEqual(['-28.78', false]);
  });

  it('pays for an eSIM that was already being bought, and never delivers it', async () => {
    const app = await start();
    await reports(app, oneCard);
    await app.purchases();
    await reports(app, { ...oneCard, status: 'CANCELLED' });
    expect(await statuses()).toEqual(['PURCHASING']);

    await bringEsims(app);
    await app.deliveries();

    expect(await statuses()).toEqual(['REFUNDED']);
    expect([await ledger(), app.marketplace('SHOPEE').messages]).toEqual([[cost], []]);
  });
});

describe("the platform's refund total", () => {
  const all = (totalMyr: string) =>
    refund({ totalMyr: new Decimal(totalMyr), status: 'APPROVED', items: [{ externalItemId: '1', quantity: 3 }] });

  it('is shared out over the cards, adding up exactly, and follows the platform', async () => {
    const app = await start();
    await delivered(app, shopee);

    await reports(app, shopee, [all('40.00')]);
    // 40.00 / 3
    expect(await saved()).toEqual([['R1', 'APPROVED', [1, 'certain', '13.33'], [2, 'certain', '13.33'], [3, 'certain', '13.34']]]);
    await reports(app, shopee, [all('30.00')]);

    expect(await saved()).toEqual([['R1', 'APPROVED', [1, 'certain', '10.00'], [2, 'certain', '10.00'], [3, 'certain', '10.00']]]);
    expect((await db.refundCase.findFirstOrThrow()).buyerRefundMyr!.toFixed(2)).toBe('30.00');
  });

  it('is shared out by price when the cards cost different amounts', async () => {
    const app = await start();
    const mixed = paid({
      items: [item('SP1', '1', 1), { ...item('SP1', '2', 1), sku: 'SP1-CN-DAY-UNL-04D', unitPriceMyr: new Decimal('73.08') }],
    });
    await delivered(app, mixed);

    await reports(app, mixed, [
      refund({ totalMyr: new Decimal('50.00'), items: [{ externalItemId: '1', quantity: 1 }, { externalItemId: '2', quantity: 1 }] }),
    ]);

    // 50.00 x 14.88 / 87.96 = 8.4584; the rest is 41.54
    expect(await saved()).toEqual([['R1', 'REQUESTED', [1, 'certain', '8.46'], [2, 'certain', '41.54']]]);
  });

  it('is empty while the platform does not say', async () => {
    const app = await start();
    await delivered(app, oneCard);
    await reports(app, oneCard, [refund({ totalMyr: null })]);

    expect(await saved()).toEqual([['R1', 'REQUESTED', [1, 'certain', null]]]);
  });
});
