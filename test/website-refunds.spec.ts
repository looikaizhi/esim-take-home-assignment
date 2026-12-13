import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PurchaseRefused } from '../src/fulfilment/purchase-admin.js';
import { providerRefundState } from '../src/refunds/provider-refunds.js';
import { RefundRefused } from '../src/refunds/refund-refused.js';
import { seedChina } from './support/catalogue.js';
import { useTestDatabase } from './support/database.js';
import { FakeProvider } from './support/fake-provider.js';
import { cardsOf, MINUTE, oneCard, startFlow, twoCards } from './support/flow.js';
import { assertInvariants } from './support/invariants.js';

const db = useTestDatabase();
let provider: FakeProvider;
const DAY = 24 * 60 * MINUTE;
// Three cards at RM 14.88 each; each costs USD 2.48 x 4.00 = RM 9.92.
const threeCards = { ...oneCard, orderId: 'W2001', totalPaidMyr: '44.64', items: [{ ...oneCard.items[0]!, quantity: 3 }] };

const cards = () => cardsOf(db);
const statuses = async () => (await cards()).map((c) => c.status);
/** Without what the buyer paid, which test/order-profit.spec.ts covers. */
const ledger = async () =>
  (await db.financeEntry.findMany({ where: { label: { notIn: ['Buyer paid', 'Gateway fee'] } }, orderBy: [{ label: 'asc' }, { id: 'asc' }] })).map((e) => [
    e.label,
    e.amount.toFixed(2),
    e.currency,
    e.amountMyr.toFixed(2),
  ]);
const cost = ['eSIM cost', '-2.48', 'USD', '-9.92'];
const buyerRefund = (amount: string) => ['Buyer Refund', `-${amount}`, 'MYR', `-${amount}`];

beforeEach(async () => {
  provider = new FakeProvider();
  await seedChina(db);
});
afterEach(() => assertInvariants(db, provider));

type Flow = Awaited<ReturnType<typeof startFlow>>;

/** Places an order; returns its page and its cards' ids. */
async function place(app: Flow, body: object) {
  const { orderPage } = (await app.placeOrder(body).expect(200)).body as { orderPage: string };
  return { orderPage, ids: (await cards()).map((c) => c.id) };
}
async function bringEsims(app: Flow) {
  await app.purchases();
  for (const key of provider.sales.keys()) await app.notify(provider.issuedWebhook(key));
}
/** An order whose cards are all delivered. */
async function delivered(app: Flow, body: object) {
  const placed = await place(app, body);
  await bringEsims(app);
  await app.deliveries();
  return placed;
}
/** Asks to refund these cards; returns the refund's id. */
async function ask(app: Flow, orderPage: string, ids: string[], requestId = 'R1') {
  return (await app.askRefund(orderPage, { requestId, cards: ids }).expect(200)).body.id as string;
}
/** Each card's status on the order page, and whether its QR code is there. */
const shown = async (app: Flow, orderPage: string) =>
  ((await app.orderPage(orderPage).expect(200)).body.cards as { status: string; lpa?: string }[]).map((c) => [
    c.status,
    c.lpa !== undefined,
  ]);

describe('asking for a refund', () => {
  it('is for the cards the buyer picks, and counts once when it is sent twice', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await delivered(app, threeCards);

    const first = await app.askRefund(orderPage, { requestId: 'R1', cards: [ids[0], ids[2]], reason: 'Trip cancelled' }).expect(200);
    const again = await app.askRefund(orderPage, { requestId: 'R1', cards: [ids[2], ids[0]] }).expect(200);

    expect(first.body).toEqual({ id: expect.any(String), status: 'requested', cards: [ids[0], ids[2]], canWithdraw: true });
    expect(again.body).toEqual(first.body);
    expect((await app.orderPage(orderPage)).body.refunds).toEqual([first.body]);
    expect(await db.refundCase.findMany()).toMatchObject([{ status: 'REQUESTED', reason: 'Trip cancelled' }]);
    expect(await shown(app, orderPage)).toEqual([['refund requested', false], ['ready', true], ['refund requested', false]]);
  });

  it('is refused for what cannot be refunded', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await delivered(app, twoCards);
    await ask(app, orderPage, [ids[0]!]);

    await app.askRefund(orderPage, { requestId: 'R1', cards: [ids[1]] }).expect(409); // the same request, changed
    await app.askRefund(orderPage, { requestId: 'R2', cards: ids }).expect(409); // one is being refunded already
    await app.askRefund(orderPage, { requestId: 'R2', cards: ['someone-elses'] }).expect(400);
    await app.askRefund(orderPage, { requestId: 'R2', cards: [] }).expect(400);
    await app.askRefund('/orders/wrong', { requestId: 'R2', cards: ids }).expect(404);
    await app.withdrawRefund(orderPage, 'wrong').expect(404);

    expect(await db.refundItem.count()).toBe(1);
  });

  it.each(['rejected', 'withdrawn'])('holds only that card, whatever its state, until it is %s', async (end) => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await place(app, threeCards);
    const [first, second, third] = ids as [string, string, string];
    const release = async (refund: string) => {
      if (end === 'rejected') await app.refunds.reject(refund);
      else await app.withdrawRefund(orderPage, refund).expect(200);
    };

    // Not bought: not bought while it is held.
    let refund = await ask(app, orderPage, [first], 'R1');
    await app.purchases();
    app.clock.advance(5 * MINUTE);
    await app.purchases();
    expect([await statuses(), provider.calls.length]).toEqual([['QUEUED', 'PURCHASING', 'PURCHASING'], 2]);
    await release(refund);
    await app.purchases();
    expect(await statuses()).toEqual(['PURCHASING', 'PURCHASING', 'PURCHASING']);

    // Bought: not delivered while it is held.
    refund = await ask(app, orderPage, [second], 'R2');
    for (const key of provider.sales.keys()) await app.notify(provider.issuedWebhook(key));
    await app.deliveries();
    expect(await statuses()).toEqual(['DELIVERED', 'ISSUED', 'DELIVERED']);
    await release(refund);
    await app.deliveries();
    expect(await statuses()).toEqual(['DELIVERED', 'DELIVERED', 'DELIVERED']);

    // Delivered: its QR code hidden while it is held.
    refund = await ask(app, orderPage, [third], 'R3');
    expect(await shown(app, orderPage)).toEqual([['ready', true], ['ready', true], ['refund requested', false]]);
    await release(refund);
    expect(await shown(app, orderPage)).toEqual([['ready', true], ['ready', true], ['ready', true]]);
    expect(await ledger()).toEqual([cost, cost, cost]);
  });

  it('is decided once: approved, rejected or withdrawn', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await delivered(app, twoCards);

    const contested = await ask(app, orderPage, [ids[0]!], 'R1');
    const both = await Promise.allSettled([app.approveRefund(contested), app.refunds.reject(contested)]);
    expect(both.filter((r) => r.status === 'rejected').map((r) => r.reason)).toEqual([expect.any(RefundRefused)]);

    const approved = await ask(app, orderPage, [ids[1]!], 'R2');
    await app.approveRefund(approved);
    await app.withdrawRefund(orderPage, approved).expect(409);
    await expect(app.approveRefund(approved)).rejects.toThrow(RefundRefused);
    await expect(app.refunds.reject(approved)).rejects.toThrow(RefundRefused);
    // The contested one is refunded once, or not at all.
    const first = (await statuses())[0];
    expect(await ledger()).toEqual(
      first === 'REFUNDED' ? [buyerRefund('14.88'), buyerRefund('14.88'), cost, cost] : [buyerRefund('14.88'), cost, cost],
    );
  });

  it('can be made again after a rejection, but never twice at once', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await delivered(app, oneCard);
    const rejected = await ask(app, orderPage, ids, 'R1');
    await app.refunds.reject(rejected);

    const answers = await Promise.all(['R2', 'R3'].map((requestId) => app.askRefund(orderPage, { requestId, cards: ids })));

    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    // And the database itself refuses a second one.
    await expect(
      db.refundItem.update({
        where: { refundCaseId_esimUnitId: { refundCaseId: rejected, esimUnitId: ids[0]! } },
        data: { activeUnitId: ids[0]! },
      }),
    ).rejects.toThrow(/activeUnitId/);
  });

  it('may be opened by an admin instead', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await delivered(app, oneCard);
    const order = await db.order.findFirstOrThrow();

    const { id } = await app.refunds.openByAdmin(order.id, { requestId: 'A1', cards: ids, reason: 'We cannot supply it' });
    expect(await shown(app, orderPage)).toEqual([['refund requested', false]]);
    await app.withdrawRefund(orderPage, id).expect(409); // not the buyer's to withdraw
    await app.approveRefund(id);

    expect(await statuses()).toEqual(['REFUNDED']);
  });
});

describe('an approved refund', () => {
  it('cancels a card not bought yet, at no cost, and leaves the others alone', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await place(app, twoCards);
    await app.approveRefund(await ask(app, orderPage, [ids[0]!]));

    app.clock.advance(DAY);
    await bringEsims(app);
    await app.deliveries();

    expect([await statuses(), provider.calls.length]).toEqual([['CANCELLED', 'DELIVERED'], 1]);
    expect(await shown(app, orderPage)).toEqual([['refunded', false], ['ready', true]]);
    expect(await ledger()).toEqual([buyerRefund('14.88'), cost]);
    expect((await db.order.findFirstOrThrow()).shippedAt).not.toBeNull(); // a refunded card does not block it
  });

  it('stops a delivered card for good', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await delivered(app, twoCards);

    await app.approveRefund(await ask(app, orderPage, [ids[1]!]));

    expect(await statuses()).toEqual(['DELIVERED', 'REFUNDED']);
    expect(await shown(app, orderPage)).toEqual([['ready', true], ['refunded', false]]);
    expect(await ledger()).toEqual([buyerRefund('14.88'), cost, cost]);
    await app.askRefund(orderPage, { requestId: 'R2', cards: [ids[1]] }).expect(409);
  });

  it('while the card is being bought: the eSIM that comes is paid for, but never delivered', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await place(app, oneCard);
    await app.purchases();
    await app.approveRefund(await ask(app, orderPage, ids));
    expect(await statuses()).toEqual(['PURCHASING']); // too late to stop
    expect(await shown(app, orderPage)).toEqual([['refunded', false]]);

    await app.notify(provider.issuedWebhook(provider.calls[0]!.idempotencyKey));
    await app.deliveries();

    expect(await statuses()).toEqual(['REFUNDED']);
    expect((await cards())[0]!.lpa).not.toBeNull();
    expect(await shown(app, orderPage)).toEqual([['refunded', false]]);
    expect(await ledger()).toEqual([buyerRefund('14.88'), cost]);
  });

  it('while the card is being bought, and the purchase then fails: the card is cancelled', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await place(app, oneCard);
    provider.script.push(async () => ({ kind: 'accepted', providerOrderNo: 'PV-FAILS-LATER' }));
    await app.purchases();
    await app.approveRefund(await ask(app, orderPage, ids));

    await app.notify(provider.failedWebhook(provider.calls[0]!.idempotencyKey, '5044'));
    app.clock.advance(DAY);
    await app.purchases();

    expect([await statuses(), provider.calls.length]).toEqual([['CANCELLED'], 1]);
    expect(await ledger()).toEqual([buyerRefund('14.88')]);
  });

  it('cancels a card that could not be bought; while the refund is open, an admin cannot retry it', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await place(app, oneCard);
    provider.script.push(async () => ({ kind: 'rejected', code: '4010' }));
    await app.purchases();
    const refund = await ask(app, orderPage, ids);

    await expect(app.admin.retry(ids[0]!)).rejects.toThrow(PurchaseRefused);
    expect(await app.admin.retryAfterTopUp()).toBe(0);
    await app.refunds.reject(refund);
    expect(await statuses()).toEqual(['FAILED']); // still for an admin to decide
    await app.approveRefund(await ask(app, orderPage, ids, 'R2'));

    expect([await statuses(), provider.calls.length]).toEqual([['CANCELLED'], 1]);
    expect(await ledger()).toEqual([buyerRefund('14.88')]);
  });

  it('keeps a card that is bought but not delivered from ever being delivered', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await place(app, oneCard);
    await bringEsims(app);

    await app.approveRefund(await ask(app, orderPage, ids));
    await app.deliveries();

    expect(await statuses()).toEqual(['REFUNDED']);
    expect(await ledger()).toEqual([buyerRefund('14.88'), cost]);
  });
});

describe('a refund meeting a purchase or a delivery', () => {
  it('never buys again after a failure while it waits, however long; rejected, it buys', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await place(app, oneCard);
    provider.script.push(async () => ({ kind: 'accepted', providerOrderNo: 'PV-FAILS-LATER' }));
    await app.purchases();
    const refund = await ask(app, orderPage, ids);
    await app.notify(provider.failedWebhook(provider.calls[0]!.idempotencyKey, '5044'));

    for (let day = 0; day < 3; day++) {
      app.clock.advance(DAY);
      await app.purchases();
    }
    expect([await statuses(), provider.calls.length]).toEqual([['QUEUED'], 1]);

    await app.refunds.reject(refund);
    await bringEsims(app);
    expect([await statuses(), provider.calls.length]).toEqual([['ISSUED'], 2]);
  });

  it('only looks up a purchase whose result is unknown, and never sends it again', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await place(app, oneCard);
    provider.script.push(async (input) => {
      provider.sell(input);
      return { kind: 'unknown', reason: 'timed out' };
    });
    provider.lookupScript.push(async () => null); // not visible yet
    await app.purchases();
    const refund = await ask(app, orderPage, ids);

    app.clock.advance(2 * MINUTE);
    await app.purchases();
    expect([provider.calls.length, provider.lookups.length, await statuses()]).toEqual([1, 1, ['PURCHASING']]);
    await app.approveRefund(refund);
    app.clock.advance(2 * MINUTE);
    await app.purchases();

    expect([provider.calls.length, provider.lookups.length, await statuses()]).toEqual([1, 2, ['REFUNDED']]);
    expect(await ledger()).toEqual([buyerRefund('14.88'), cost]);
  });

  it('goes on with the same key when it is rejected, however long the result was unknown', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await place(app, oneCard);
    provider.script.push(async () => ({ kind: 'unknown', reason: 'timed out' }));
    await app.purchases();
    const refund = await ask(app, orderPage, ids);
    for (let i = 0; i < 12; i++) {
      app.clock.advance(2 * MINUTE);
      await app.purchases();
    }

    await app.refunds.reject(refund);
    await bringEsims(app);

    const key = provider.calls[0]!.idempotencyKey;
    expect(provider.calls.map((call) => call.idempotencyKey)).toEqual([key, key]);
    expect([await statuses(), await ledger()]).toEqual([['ISSUED'], [cost]]);
  });

  it('stops looking after 10 tries in all, for an admin to decide', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await place(app, oneCard);
    provider.script.push(async () => ({ kind: 'unknown', reason: 'timed out' }));
    await app.purchases();
    await app.approveRefund(await ask(app, orderPage, ids));

    for (let i = 0; i < 12; i++) {
      app.clock.advance(2 * MINUTE);
      await app.purchases();
    }
    expect([provider.calls.length, provider.lookups.length]).toEqual([1, 9]);
    await app.admin.confirmNotBought((await cards())[0]!.attempts[0]!.id);

    expect(await statuses()).toEqual(['CANCELLED']);
  });

  it.each([
    ['delivery', 'refund', 'DELIVERED'],
    ['refund', 'delivery', 'ISSUED'],
  ] as const)('is safe when the %s gets the order lock before the %s', async (first, second, status) => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await place(app, oneCard);
    await bringEsims(app);
    const { orderId } = (await cards())[0]!.orderItem;
    const start = {
      delivery: async () => app.deliveries(),
      refund: async () => void (await app.askRefund(orderPage, { requestId: 'R1', cards: ids }).expect(200)),
    };
    /** Until this many are waiting for a lock. */
    const waiting = (count: number) =>
      vi.waitFor(
        async () => {
          const [row] = await db.$queryRaw<{ n: bigint }[]>`
            SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
          expect(Number(row!.n)).toBe(count);
        },
        { timeout: 4_000 },
      );

    // Both start, and queue for the order lock, before either can see what the other does.
    let running: Promise<void>[] = [];
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
      running = [start[first]()];
      await waiting(1);
      running.push(start[second]());
      await waiting(2);
    });
    await Promise.all(running);

    expect(await statuses()).toEqual([status]);
    expect(await shown(app, orderPage)).toEqual([['refund requested', false]]);
    await app.deliveries();
    expect(await statuses()).toEqual([status]);
  });
});

describe('how much the buyer gets back', () => {
  it.each([
    ['not installed', 'NOTACTIVE', 'nodownload', 'unused'],
    ['not installed', null, 'Released', 'unused'],
    ['installed, never connected', 'NOTACTIVE', 'Installed', 'unclear'],
    ['installed, never connected', 'NOTACTIVE', 'activated', 'unclear'],
    ['expired', 'EXPIRED', 'nodownload', 'unclear'],
    ['of unknown status', null, null, 'unclear'],
    ['connected', 'ACTIVATED', 'Enabled', 'used'],
    ['connected', 'INUSE', 'nodownload', 'used'],
    ['used up', 'USED', 'Enabled', 'used'],
  ] as const)('a card that is %s (%s, %s) counts as %s', async (_, orderStatus, profileState, usage) => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await delivered(app, oneCard);
    provider.statuses.set(provider.calls[0]!.idempotencyKey, { orderStatus, profileState });
    const refund = await ask(app, orderPage, ids);

    expect(await app.refunds.review(refund)).toEqual([
      { cardId: ids[0], usage, paidMyr: '14.88', defaultMyr: usage === 'unused' ? '14.88' : null },
    ]);
    if (usage === 'unused') return;
    await expect(app.approveRefund(refund)).rejects.toThrow('enter the amount');
    await app.approveRefund(refund, { [ids[0]!]: '5.00' });
    expect(await ledger()).toEqual([buyerRefund('5.00'), cost]);
  });

  it.each([
    ['newer', 1000],
    ['of the moment it was asked', 0],
  ])('never lets a lookup replace a notice of use, %s, that came while it ran', async (_, offset) => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await delivered(app, oneCard);
    const refund = await ask(app, orderPage, ids);
    const key = provider.calls[0]!.idempotencyKey;
    const stale = (await provider.findOrder(provider.calls[0]!.channelOrderNo))!;
    provider.lookupScript.push(async () => {
      const later = new Date(app.clock.now().getTime() + offset).toISOString();
      await app.notify(provider.orderStatusWebhook(key, 'INUSE', later));
      return stale;
    });

    await app.refunds.review(refund);

    expect((await cards())[0]!.providerOrderStatus).toBe('INUSE');
  });

  it.each([1000, 0])('counts a notice of use that came while the provider was asked, %i ms after it was', async (offset) => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await delivered(app, oneCard);
    const refund = await ask(app, orderPage, ids);
    const key = provider.calls[0]!.idempotencyKey;
    const stale = (await provider.findOrder(provider.calls[0]!.channelOrderNo))!; // not installed
    provider.lookupScript.push(async () => {
      await app.notify(provider.orderStatusWebhook(key, 'INUSE', new Date(app.clock.now().getTime() + offset).toISOString()));
      return stale;
    });

    expect(await app.refunds.review(refund)).toEqual([{ cardId: ids[0], usage: 'used', paidMyr: '14.88', defaultMyr: null }]);
    await expect(app.approveRefund(refund)).rejects.toThrow(`Card ${ids[0]} is used: enter the amount`);
    await app.approveRefund(refund, { [ids[0]!]: '5.00' });
    expect(await ledger()).toEqual([buyerRefund('5.00'), cost]);
  });

  it('refuses an amount the admin decided on before the card was used', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await delivered(app, oneCard);
    const refund = await ask(app, orderPage, ids);
    const [seen] = await app.refunds.review(refund);
    expect(seen).toEqual({ cardId: ids[0], usage: 'unused', paidMyr: '14.88', defaultMyr: '14.88' });
    const later = new Date(app.clock.now().getTime() + 1000).toISOString();
    await app.notify(provider.orderStatusWebhook(provider.calls[0]!.idempotencyKey, 'INUSE', later));

    await expect(app.refunds.approve(refund, { seen: { [ids[0]!]: 'unused' }, amounts: { [ids[0]!]: '14.88' } })).rejects.toThrow(
      `Card ${ids[0]} has been used since you looked: look again`,
    );
    expect([await statuses(), await ledger()]).toEqual([['DELIVERED'], [cost]]);
    await app.refunds.approve(refund, { seen: { [ids[0]!]: 'used' }, amounts: { [ids[0]!]: '5.00' } });
    expect([await statuses(), await ledger()]).toEqual([['REFUNDED'], [buyerRefund('5.00'), cost]]);
  });

  it('checks again for use once it holds the order, after asking the provider', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await delivered(app, oneCard);
    const refund = await ask(app, orderPage, ids);
    const review = app.refunds.review.bind(app.refunds);
    vi.spyOn(app.refunds, 'review').mockImplementationOnce(async (...args) => {
      const reviewed = await review(...args); // unused, as the provider says
      const later = new Date(app.clock.now().getTime() + 1000).toISOString();
      await app.notify(provider.orderStatusWebhook(provider.calls[0]!.idempotencyKey, 'INUSE', later));
      return reviewed;
    });

    await expect(app.refunds.approve(refund, { seen: { [ids[0]!]: 'unused' } })).rejects.toThrow(`Card ${ids[0]} has been used since you looked: look again`);
    expect([await statuses(), await ledger()]).toEqual([['DELIVERED'], [cost]]);
  });

  it.each([
    ['does not know the card', async () => null],
    ['cannot be asked', async () => Promise.reject(new Error('Provider unreachable'))],
  ])('is for a used card still, when the provider told us of its use and now %s', async (_, answer) => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await delivered(app, oneCard);
    const key = provider.calls[0]!.idempotencyKey;
    await app.notify(provider.orderStatusWebhook(key, 'INUSE', app.clock.now().toISOString()));
    const refund = await ask(app, orderPage, ids);
    vi.spyOn(provider, 'findOrder').mockImplementation(answer);

    const [reviewed] = await app.refunds.review(refund);
    expect(reviewed).toMatchObject({ usage: 'used', defaultMyr: null });
    await app.refunds.approve(refund, { seen: { [ids[0]!]: reviewed!.usage }, amounts: { [ids[0]!]: '5.00' } });

    expect([await statuses(), await ledger()]).toEqual([['REFUNDED'], [buyerRefund('5.00'), cost]]);
  });

  it('is not the whole price by default when the provider told us the card was not installed, and now does not know it', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await delivered(app, oneCard);
    const key = provider.calls[0]!.idempotencyKey;
    await app.notify(provider.orderStatusWebhook(key, 'NOTACTIVE', app.clock.now().toISOString()));
    await app.notify(provider.profileWebhook(key, 'nodownload', app.clock.now().toISOString())); // as unused as it gets
    const refund = await ask(app, orderPage, ids);
    vi.spyOn(provider, 'findOrder').mockResolvedValue(null);

    expect(await app.refunds.review(refund)).toEqual([{ cardId: ids[0], usage: 'unclear', paidMyr: '14.88', defaultMyr: null }]);
  });

  it('is for an admin to say when the provider cannot tell', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await delivered(app, oneCard);
    const refund = await ask(app, orderPage, ids);
    provider.lookupScript.push(async () => Promise.reject(new Error('Provider unreachable')));
    provider.lookupScript.push(async () => null);

    const unclear = { seen: { [ids[0]!]: 'unclear' as const } };
    await expect(app.refunds.approve(refund, unclear)).rejects.toThrow('enter the amount');
    await expect(app.refunds.approve(refund, unclear)).rejects.toThrow('enter the amount');
    expect(await statuses()).toEqual(['DELIVERED']);
  });

  it('cannot be more than was paid for that card', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await delivered(app, twoCards);
    const refund = await ask(app, orderPage, ids);

    for (const amount of ['14.89', '-0.01', '1.005', 'abc']) {
      await expect(app.approveRefund(refund, { [ids[0]!]: amount })).rejects.toThrow(RefundRefused);
    }
    await expect(app.approveRefund(refund, { 'another-card': '1.00' })).rejects.toThrow(RefundRefused);
    await app.approveRefund(refund, { [ids[0]!]: '0' });

    const items = await db.refundItem.findMany({ orderBy: { buyerRefundMyr: 'asc' } });
    expect(items.map((i) => [i.esimUnitId, i.buyerRefundMyr!.toFixed(2)])).toEqual([
      [ids[0], '0.00'],
      [ids[1], '14.88'],
    ]);
  });

  it('is shared out from what the buyer really paid when a voucher made the order cheaper', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await delivered(app, { ...threeCards, totalPaidMyr: '40.00' });

    const refund = await ask(app, orderPage, ids);

    // 40.00 / 3
    expect((await app.refunds.review(refund)).map((c) => c.paidMyr)).toEqual(['13.33', '13.33', '13.34']);
  });

  it('is nothing for a free gift, which takes none of the sen a voucher leaves over', async () => {
    const app = await startFlow(provider);
    const gift = { itemId: '2', sku: 'WEB-CN-DAY-1GB-04D', quantity: 1, unitPriceMyr: '0.00' };
    const { orderPage, ids } = await delivered(app, { ...oneCard, orderId: 'W2002', totalPaidMyr: '119.97', items: [{ ...oneCard.items[0]!, quantity: 4, unitPriceMyr: '30.00' }, gift] });

    const refund = await ask(app, orderPage, ids);

    // 119.97 x 30 / 120 = 29.9925: 29.99 three times, and the last card at a price takes the 30.00 left.
    expect((await app.refunds.review(refund)).map((c) => [c.paidMyr, c.defaultMyr])).toEqual([
      ['29.99', '29.99'],
      ['29.99', '29.99'],
      ['29.99', '29.99'],
      ['30.00', '30.00'],
      ['0.00', '0.00'],
    ]);
  });
});

describe('a refunded card that is used', () => {
  /** A delivered card, refunded. Returns the key of its purchase. */
  async function refundedCard(app: Flow) {
    const { orderPage, ids } = await delivered(app, oneCard);
    await app.approveRefund(await ask(app, orderPage, ids), { [ids[0]!]: '5.00' });
    return provider.calls[0]!.idempotencyKey;
  }
  const inUse = { orderStatus: 'INUSE', profileState: 'Enabled' };

  it('is ended at the provider when it was in use as the refund was approved', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await delivered(app, oneCard);
    const key = provider.calls[0]!.idempotencyKey;
    provider.statuses.set(key, inUse);
    const refund = await ask(app, orderPage, ids);
    await app.refunds.review(refund);
    await app.stoppedCards();
    expect(provider.terminations).toEqual([]); // only asked for so far

    await app.approveRefund(refund, { [ids[0]!]: '5.00' });
    app.clock.advance(MINUTE);
    await app.stoppedCards();
    app.clock.advance(MINUTE);
    await app.stoppedCards();

    const { orderNo, iccid } = provider.sales.get(key)!;
    expect(provider.terminations).toEqual([{ providerOrderNo: orderNo, iccid }]);
    expect((await cards())[0]!.terminatedAt).not.toBeNull();
  });

  it('is ended when it starts being used later, as the provider tells us', async () => {
    const app = await startFlow(provider);
    const key = await refundedCard(app);
    await app.stoppedCards();
    expect(provider.terminations).toEqual([]);

    await app.notify(provider.orderStatusWebhook(key, 'INUSE', '2026-01-16T10:00:00Z'));
    app.clock.advance(MINUTE);
    await app.stoppedCards();

    expect(provider.terminations).toHaveLength(1);
  });

  it('is looked up once a day, and ended when found in use', async () => {
    const app = await startFlow(provider);
    const key = await refundedCard(app);
    await app.stoppedCards();
    const before = provider.lookups.length;

    app.clock.advance(DAY - MINUTE);
    await app.stoppedCards();
    expect(provider.lookups).toHaveLength(before);
    provider.statuses.set(key, inUse);
    app.clock.advance(MINUTE);
    await app.stoppedCards();

    expect(provider.lookups).toHaveLength(before + 1);
    expect(provider.terminations).toHaveLength(1);
    app.clock.advance(DAY);
    await app.stoppedCards();
    expect(provider.lookups).toHaveLength(before + 1); // ended: nothing left to watch
  });

  it('goes on past a card the provider cannot answer about, which holds up no other, and is asked about again the next day', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await delivered(app, twoCards);
    await app.approveRefund(await ask(app, orderPage, ids));
    const before = provider.lookups.length;
    const [first] = (await db.providerOrder.findMany({ orderBy: { esimUnitId: 'asc' } })).map((a) => a.channelOrderNo);
    const findOrder = provider.findOrder.bind(provider);
    vi.spyOn(provider, 'findOrder').mockImplementation(async (no) => (no === first ? Promise.reject(new Error('Bad record')) : findOrder(no)));

    await app.stoppedCards();
    expect(provider.lookups.slice(before)).toHaveLength(1); // the second one, past the first
    app.clock.advance(60 * MINUTE);
    await app.stoppedCards();
    expect(provider.lookups.slice(before)).toHaveLength(1); // one card alone is no outage: tomorrow

    app.clock.advance(DAY);
    await app.stoppedCards();
    expect(vi.mocked(provider.findOrder).mock.calls.map(([no]) => no === first)).toEqual([true, false, true, false]);
  });

  it('stops after 3 cards in a row the provider cannot answer about, and goes on after them an hour later', async () => {
    const app = await startFlow(provider);
    const fourCards = { ...oneCard, orderId: 'W2003', totalPaidMyr: '59.52', items: [{ ...oneCard.items[0]!, quantity: 4 }] };
    const { orderPage, ids } = await delivered(app, fourCards);
    await app.approveRefund(await ask(app, orderPage, ids));
    const asked = vi.spyOn(provider, 'findOrder').mockRejectedValue(new Error('Provider unreachable'));

    await app.stoppedCards();
    expect(asked).toHaveBeenCalledTimes(3); // the provider is down: the fourth waits
    app.clock.advance(59 * MINUTE);
    await app.stoppedCards();
    expect(asked).toHaveBeenCalledTimes(3);
    app.clock.advance(MINUTE);
    await app.stoppedCards();

    expect(asked).toHaveBeenCalledTimes(4); // the fourth, after the three
    expect(new Set(asked.mock.calls.map(([no]) => no)).size).toBe(4);
  });

  it('is left to an admin when the provider cannot end this type of card (6001)', async () => {
    const app = await startFlow(provider);
    provider.statuses.set(await refundedCard(app), inUse);
    provider.terminateAnswer = 'unsupported';

    await app.stoppedCards();
    app.clock.advance(DAY);
    await app.stoppedCards();

    expect(provider.terminations).toHaveLength(1);
    expect((await cards())[0]).toMatchObject({
      terminatedAt: null,
      terminateError: 'The provider cannot terminate this type of card',
    });
  });

  it.each([
    ['not-allowed', DAY],
    ['unreachable', MINUTE],
  ])('is tried again when the provider did not end it (%s)', async (why, after) => {
    const app = await startFlow(provider);
    provider.statuses.set(await refundedCard(app), inUse);
    if (why === 'not-allowed') provider.terminateAnswer = 'not-allowed';
    else vi.spyOn(provider, 'terminate').mockRejectedValueOnce(new Error('Provider unreachable'));
    await app.stoppedCards();
    expect((await cards())[0]!.terminatedAt).toBeNull();

    provider.terminateAnswer = 'done';
    app.clock.advance(after);
    await app.stoppedCards();

    expect((await cards())[0]).toMatchObject({ terminatedAt: expect.any(Date), terminateError: null });
  });
});

describe('a Provider Refund', () => {
  async function refundItem(app: Flow) {
    const { orderPage, ids } = await delivered(app, oneCard);
    await app.approveRefund(await ask(app, orderPage, ids));
    return db.refundItem.findFirstOrThrow();
  }
  const state = async () =>
    providerRefundState(await db.refundItem.findFirstOrThrow({ include: { esimUnit: true, refundCase: true } }));
  const credit = async () => (await ledger()).filter(([label]) => label === 'Provider Refund');

  it('goes from not requested, to waiting, to recorded, at the rate of the original cost', async () => {
    const app = await startFlow(provider);
    const { id } = await refundItem(app);
    // Suppose the card was bought at this rate; today's is 4.00.
    await db.providerOrder.updateMany({ data: { fxRate: '4.4321' } });
    expect(await state()).toBe('not requested');

    await app.providerRefunds.markRequested(id);
    expect([await state(), await credit()]).toEqual(['waiting', []]);
    await app.providerRefunds.record(id, '2.48');

    expect(await state()).toBe('recorded');
    // 2.48 x 4.4321 = 10.991608
    expect(await ledger()).toEqual([buyerRefund('14.88'), cost, ['Provider Refund', '2.48', 'USD', '10.99']]);
  });

  it('can be corrected without counting twice, and 0 is not the same as nothing recorded', async () => {
    const app = await startFlow(provider);
    const { id } = await refundItem(app);

    await app.providerRefunds.record(id, '0');
    expect([await state(), await credit()]).toEqual(['recorded', [['Provider Refund', '0.00', 'USD', '0.00']]]);
    await app.providerRefunds.record(id, '1.24');

    expect(await credit()).toEqual([['Provider Refund', '1.24', 'USD', '4.96']]);
    expect((await db.refundItem.findFirstOrThrow()).providerRefundUsd!.toFixed(2)).toBe('1.24');
    for (const bad of ['-1', '1.005']) {
      await expect(app.providerRefunds.record(id, bad)).rejects.toThrow(RefundRefused);
    }
  });

  it('is recorded for part of the price of one card out of three', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await delivered(app, threeCards);
    await app.approveRefund(await ask(app, orderPage, [ids[1]!]), { [ids[1]!]: '5.00' });

    await app.providerRefunds.record((await db.refundItem.findFirstOrThrow()).id, '0.50');

    // USD 0.50 x 4.00
    expect(await ledger()).toEqual([buyerRefund('5.00'), cost, cost, cost, ['Provider Refund', '0.50', 'USD', '2.00']]);
  });

  it('is recorded too for an eSIM that came after its card was cancelled', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await place(app, oneCard);
    await app.purchases();
    const key = provider.calls[0]!.idempotencyKey;
    await app.approveRefund(await ask(app, orderPage, ids));
    await app.notify(provider.failedWebhook(key, '5044'));
    await app.notify(provider.issuedWebhook(key)); // it succeeded after all
    const [card] = await cards();
    expect([card!.status, card!.lpa, card!.attempts[0]!.status]).toEqual(['CANCELLED', null, 'EXTRA']);

    await app.providerRefunds.recordExtra(card!.attempts[0]!.id, '1.00');
    await app.providerRefunds.recordExtra(card!.attempts[0]!.id, '2.48');

    expect(await ledger()).toEqual([buyerRefund('14.88'), cost, ['Provider Refund', '2.48', 'USD', '9.92']]);
  });

  it('is only for a card that was bought and refunded', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await place(app, oneCard);
    const refund = await ask(app, orderPage, ids);
    const { id } = await db.refundItem.findFirstOrThrow();
    await expect(app.providerRefunds.markRequested(id)).rejects.toThrow(RefundRefused); // not approved yet
    await app.approveRefund(refund);

    await expect(app.providerRefunds.record(id, '1.00')).rejects.toThrow(RefundRefused); // never bought
    expect(await state()).toBeNull();
  });
});
