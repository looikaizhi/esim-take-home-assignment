import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PurchaseRefused } from '../src/fulfilment/purchase-admin.js';
import { china, seedChina } from './support/catalogue.js';
import { useTestDatabase } from './support/database.js';
import { FakeProvider } from './support/fake-provider.js';
import { cardsOf, MINUTE, oneCard, startFlow, twoCards } from './support/flow.js';
import { assertInvariants } from './support/invariants.js';

const db = useTestDatabase();
let provider: FakeProvider;
const cards = () => cardsOf(db);
const card = async () => (await cards())[0]!;
const keys = () => provider.calls.map((call) => call.idempotencyKey);

const unknown = () => provider.script.push(async () => ({ kind: 'unknown', reason: 'timed out' }));
const reject = (code: string) => provider.script.push(async () => ({ kind: 'rejected', code }));

beforeEach(async () => {
  provider = new FakeProvider();
  await seedChina(db);
});
afterEach(() => assertInvariants(db, provider));

describe('an answer we never got', () => {
  it('is asked again with the same key; a 4010 after it is checked with the provider, not trusted', async () => {
    const app = await startFlow(provider);
    await app.placeOrder(oneCard).expect(200);
    provider.script.push(async (input) => {
      provider.sell(input); // bought, but the answer is lost
      return { kind: 'unknown', reason: 'timed out' };
    });
    reject('4010'); // the first purchase emptied the balance

    await app.purchases();
    app.clock.advance(2 * MINUTE);
    await app.purchases();

    const key = (await card()).attempts[0]!.idempotencyKey;
    expect(keys()).toEqual([key, key]);
    expect(provider.lookups).toEqual([(await card()).attempts[0]!.channelOrderNo]);
    await app.deliveries();
    const after = await card();
    expect([after.status, after.attempts.length, after.lpa]).toEqual(['DELIVERED', 1, provider.sales.get(key)!.lpa]);
  });

  it('waits for an admin when the provider cannot find it, and gets a new key only once the admin confirms', async () => {
    const app = await startFlow(provider);
    await app.placeOrder(oneCard).expect(200);
    unknown();
    reject('4010');

    await app.purchases();
    app.clock.advance(2 * MINUTE);
    await app.purchases();
    app.clock.advance(60 * MINUTE);
    await app.purchases();

    const waiting = await card();
    const first = waiting.attempts[0]!;
    expect([waiting.status, waiting.attempts.length, first.status, first.nextRunAt]).toEqual(['PURCHASING', 1, 'PENDING', null]);
    expect(keys()).toEqual([first.idempotencyKey, first.idempotencyKey]);

    await expect(app.admin.retry(waiting.id)).rejects.toThrow(PurchaseRefused);
    await app.admin.confirmNotBought(first.id);
    expect((await card()).status).toBe('FAILED');
    expect(await app.admin.retryAfterTopUp()).toBe(1); // it was refused for a low balance
    await app.purchases();

    const second = (await card()).attempts[1]!;
    expect(keys()).toEqual([first.idempotencyKey, first.idempotencyKey, second.idempotencyKey]);
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
    await app.notify(provider.issuedWebhook(second.idempotencyKey));
  });

  it('stops after 10 tries and waits for an admin, who can look it up again or confirm it was not bought', async () => {
    const app = await startFlow(provider);
    await app.placeOrder(oneCard).expect(200);
    for (let i = 0; i < 10; i++) unknown();

    for (let i = 0; i < 11; i++) {
      await app.purchases();
      app.clock.advance(2 * MINUTE);
    }

    const attempt = (await card()).attempts[0]!;
    expect(keys()).toEqual(Array(10).fill(attempt.idempotencyKey));
    expect([attempt.status, attempt.tries, attempt.outcomeUnknown, attempt.nextRunAt]).toEqual(['PENDING', 10, true, null]);

    expect(await app.admin.lookUpAgain(attempt.id)).toBe('not found');
    expect((await card()).status).toBe('PURCHASING');
    await app.admin.confirmNotBought(attempt.id);
    const after = await card();
    expect([after.status, after.attempts[0]!.status]).toEqual(['FAILED', 'FAILED']);
  });

  it('is taken from the provider when an admin looks it up and it was bought after all', async () => {
    const app = await startFlow(provider);
    await app.placeOrder(oneCard).expect(200);
    for (let i = 0; i < 10; i++) {
      provider.script.push(async (input) => {
        provider.sell(input);
        return { kind: 'unknown', reason: 'timed out' };
      });
    }
    for (let i = 0; i < 10; i++) {
      await app.purchases();
      app.clock.advance(2 * MINUTE);
    }

    expect(await app.admin.lookUpAgain((await card()).attempts[0]!.id)).toBe('found');

    expect((await card()).status).toBe('ISSUED');
  });
});

describe('a refusal', () => {
  it('buys again with a new key after 5, 15 and 30 minutes when no card was free (5044) or the provider failed (4000), then stops', async () => {
    const app = await startFlow(provider);
    await app.placeOrder(oneCard).expect(200);
    for (const code of ['5044', '4000', '5044', '5044']) reject(code);

    await app.purchases();
    for (const wait of [5, 15, 30]) {
      app.clock.advance(wait * MINUTE - 1000);
      await app.purchases(); // a second too early
      expect(provider.calls).toHaveLength([5, 15, 30].indexOf(wait) + 1);
      app.clock.advance(1000);
      await app.purchases();
    }
    app.clock.advance(24 * 60 * MINUTE);
    await app.purchases();

    const failed = await card();
    expect(failed.status).toBe('FAILED');
    expect(failed.attempts.map((a) => [a.attemptNo, a.status, a.failureCode])).toEqual([
      [1, 'FAILED', '5044'],
      [2, 'FAILED', '4000'],
      [3, 'FAILED', '5044'],
      [4, 'FAILED', '5044'],
    ]);
    expect(keys()).toEqual(failed.attempts.map((a) => a.idempotencyKey));
    expect(new Set(keys()).size).toBe(4);
  });

  it('stops on a low balance (4010); after a top-up an admin retries every such card at once', async () => {
    const app = await startFlow(provider);
    await app.placeOrder(twoCards).expect(200);
    reject('4010');
    reject('4010');

    await app.purchases();
    app.clock.advance(24 * 60 * MINUTE);
    await app.purchases();
    expect((await cards()).map((c) => c.status)).toEqual(['FAILED', 'FAILED']);
    expect(provider.calls).toHaveLength(2);

    expect(await app.admin.retryAfterTopUp()).toBe(2);
    await app.purchases();
    for (const c of await cards()) await app.notify(provider.issuedWebhook(c.attempts[1]!.idempotencyKey));
    await app.deliveries();

    expect((await cards()).map((c) => [c.status, c.attempts.length])).toEqual([
      ['DELIVERED', 2],
      ['DELIVERED', 2],
    ]);
  });

  it.each(['4001', '4009', '4013'])('stops for a product that cannot be bought (%s); an admin buys another product instead', async (code) => {
    const app = await startFlow(provider);
    await app.placeOrder(oneCard).expect(200);
    reject(code);

    await app.purchases();
    app.clock.advance(24 * 60 * MINUTE);
    await app.purchases();
    expect([(await card()).status, provider.calls.length]).toEqual(['FAILED', 1]);

    await app.admin.retry((await card()).id, china.dayPass1Gb4Days);
    await app.purchases();
    const second = (await card()).attempts[1]!;
    await app.notify(provider.issuedWebhook(second.idempotencyKey));

    expect(provider.calls[1]!.productCode).toBe(china.dayPass1Gb4Days);
    const [cost] = await db.financeEntry.findMany({ where: { source: 'PROVIDER_COST' } });
    // The new product's cost: USD 2.88 x 4.00
    expect([cost!.amount.toFixed(2), cost!.amountMyr.toFixed(2)]).toEqual(['-2.88', '-11.52']);
  });

  it('shows the plan a retry would buy while a card bought as another product has failed again', async () => {
    const app = await startFlow(provider);
    const { orderPage } = (await app.placeOrder(oneCard).expect(200)).body as { orderPage: string };
    reject('4013');
    await app.purchases();
    await app.admin.retry((await card()).id, china.dayPass1Gb4Days);
    reject('4010');
    await app.purchases();
    const plan = async () => (await app.orderPage(orderPage).expect(200)).body.cards[0].plan;
    expect([(await card()).status, await plan()]).toEqual(['FAILED', 'China 1GB/Day · 4 Days']);

    await app.admin.retry((await card()).id); // no product given: the last one tried
    await app.purchases();
    await app.notify(provider.issuedWebhook((await card()).attempts[2]!.idempotencyKey));
    await app.deliveries();

    expect(provider.calls.map((c) => c.productCode)).toEqual([china.dayPass1Gb3Days, china.dayPass1Gb4Days, china.dayPass1Gb4Days]);
    expect(provider.sales.size).toBe(1);
    expect([(await card()).status, await plan()]).toEqual(['DELIVERED', 'China 1GB/Day · 4 Days']);
    // Paid RM 14.88, less a 3% fee (0.4464); the 4-day plan, USD 2.88 x 4.00
    const ledger = await db.financeEntry.findMany({ orderBy: { amountMyr: 'desc' } });
    expect(ledger.map((e) => [e.label, e.amount.toFixed(2), e.amountMyr.toFixed(2)])).toEqual([
      ['Buyer paid', '14.88', '14.88'],
      ['Gateway fee', '-0.45', '-0.45'],
      ['eSIM cost', '-2.88', '-11.52'],
    ]);
  });
});

describe('buying once', () => {
  it('buys one eSIM when an admin clicks retry twice', async () => {
    const app = await startFlow(provider);
    await app.placeOrder(oneCard).expect(200);
    reject('4001');
    await app.purchases();
    const failed = await card();

    const clicks = await Promise.allSettled([app.admin.retry(failed.id), app.admin.retry(failed.id)]);
    await app.purchases();

    expect(clicks.map((click) => click.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((await card()).attempts).toHaveLength(2);
    expect(provider.calls).toHaveLength(2);
    await app.notify(provider.issuedWebhook((await card()).attempts[1]!.idempotencyKey));
  });

  it('buys one eSIM when two workers take the same purchase', async () => {
    const first = await startFlow(provider);
    const second = await startFlow(provider);
    await first.placeOrder(oneCard).expect(200);

    await Promise.all([first.purchases(), second.purchases()]);

    expect(provider.calls).toHaveLength(1);
    await first.notify(provider.issuedWebhook(provider.calls[0]!.idempotencyKey));
  });

  it('is enforced by the database: a card cannot have two live purchases', async () => {
    const app = await startFlow(provider);
    await app.placeOrder(oneCard).expect(200);
    const { id, attempts } = await card();

    const second = db.providerOrder.create({
      data: { ...attempts[0]!, id: undefined, idempotencyKey: undefined, attemptNo: 2, channelOrderNo: `${id}-2` },
    });

    await expect(second).rejects.toThrow(/activeUnitId/);
  });

  it('records two costs but delivers one eSIM when a failed purchase succeeds after all', async () => {
    const app = await startFlow(provider);
    await app.placeOrder(oneCard).expect(200);
    provider.script.push(async (input) => {
      provider.sell(input); // the provider said no, but sold it anyway
      return { kind: 'rejected', code: '5044' };
    });
    await app.purchases();
    app.clock.advance(5 * MINUTE);
    await app.purchases();
    const [first, second] = (await card()).attempts;
    await app.notify(provider.issuedWebhook(second!.idempotencyKey));
    await app.deliveries();

    await app.notify(provider.issuedWebhook(first!.idempotencyKey));
    await app.deliveries();

    const after = await card();
    expect([after.status, after.lpa]).toEqual(['DELIVERED', provider.sales.get(second!.idempotencyKey)!.lpa]);
    expect(after.attempts.map((a) => a.status)).toEqual(['EXTRA', 'ISSUED']);
    // Both eSIMs were paid for: USD 2.48 x 4.00 each.
    const ledger = await db.financeEntry.findMany({ where: { source: 'PROVIDER_COST' }, orderBy: { ref: 'asc' } });
    expect(ledger.map((e) => [e.ref, e.esimUnitId, e.amount.toFixed(2), e.amountMyr.toFixed(2)]).sort()).toEqual(
      [
        [`esim-cost:${first!.id}`, after.id, '-2.48', '-9.92'],
        [`esim-cost:${second!.id}`, after.id, '-2.48', '-9.92'],
      ].sort(),
    );
  });

  it('gives a late eSIM to a card still waiting for its next try, and cancels that try', async () => {
    const app = await startFlow(provider);
    await app.placeOrder(oneCard).expect(200);
    provider.script.push(async (input) => {
      provider.sell(input);
      return { kind: 'rejected', code: '5044' };
    });
    await app.purchases();
    const [first, waiting] = (await card()).attempts;

    await app.notify(provider.issuedWebhook(first!.idempotencyKey));
    app.clock.advance(5 * MINUTE);
    await app.purchases();
    await app.deliveries();

    const after = await card();
    expect(after.attempts.map((a) => [a.id, a.status])).toEqual([
      [first!.id, 'ISSUED'],
      [waiting!.id, 'CANCELLED'],
    ]);
    expect([after.status, after.lpa, provider.calls.length]).toEqual(['DELIVERED', provider.sales.get(first!.idempotencyKey)!.lpa, 1]);
  });

  it('keeps following a try already sent when an older eSIM arrives meanwhile, and records both costs', async () => {
    const app = await startFlow(provider);
    await app.placeOrder(oneCard).expect(200);
    provider.script.push(async (input) => {
      provider.sell(input);
      return { kind: 'rejected', code: '5044' };
    });
    await app.purchases();
    const firstKey = provider.calls[0]!.idempotencyKey;
    provider.script.push(async (input) => {
      provider.sell(input);
      await app.notify(provider.issuedWebhook(firstKey)); // the older eSIM, during this call
      return { kind: 'accepted', providerOrderNo: provider.sales.get(input.idempotencyKey)!.orderNo };
    });
    app.clock.advance(5 * MINUTE);
    await app.purchases();

    const second = (await card()).attempts[1]!;
    expect([second.status, second.activeUnitId]).toEqual(['SUBMITTED', null]);
    // Its eSIM never arrives by webhook: the 10-minute lookup finds it.
    app.clock.advance(10 * MINUTE);
    await app.purchases();
    await app.deliveries();

    const after = await card();
    expect(after.attempts.map((a) => a.status)).toEqual(['ISSUED', 'EXTRA']);
    expect([after.status, after.lpa]).toEqual(['DELIVERED', provider.sales.get(firstKey)!.lpa]);
    expect(await db.financeEntry.count({ where: { source: 'PROVIDER_COST' } })).toBe(2);
  });

  it('looks up a try whose answer was lost when an older eSIM arrives meanwhile, and records both costs', async () => {
    const app = await startFlow(provider);
    await app.placeOrder(oneCard).expect(200);
    provider.script.push(async (input) => {
      provider.sell(input);
      return { kind: 'rejected', code: '5044' };
    });
    await app.purchases();
    const firstKey = provider.calls[0]!.idempotencyKey;
    provider.script.push(async (input) => {
      provider.sell(input);
      await app.notify(provider.issuedWebhook(firstKey)); // the older eSIM, during this call
      return { kind: 'unknown', reason: 'timed out' };
    });
    app.clock.advance(5 * MINUTE);
    await app.purchases();

    // Its card has an eSIM now: it is asked about, not sent again, and needs no admin.
    app.clock.advance(2 * MINUTE);
    await app.purchases();

    expect(provider.calls).toHaveLength(2);
    const after = await card();
    expect(after.attempts.map((a) => a.status)).toEqual(['ISSUED', 'EXTRA']);
    expect(await db.financeEntry.count({ where: { source: 'PROVIDER_COST' } })).toBe(2);
  });

  it('ignores a failure notice that comes after the eSIM', async () => {
    const app = await startFlow(provider);
    await app.placeOrder(oneCard).expect(200);
    await app.purchases();
    const key = provider.calls[0]!.idempotencyKey;
    await app.notify(provider.issuedWebhook(key));

    await app.notify(provider.failedWebhook(key, '5044'));
    await app.deliveries();

    const after = await card();
    expect([after.status, after.attempts.length, after.attempts[0]!.status]).toEqual(['DELIVERED', 1, 'ISSUED']);
  });

  it('takes a failure notice as final, and buys again with a new key', async () => {
    const app = await startFlow(provider);
    await app.placeOrder(oneCard).expect(200);
    unknown();
    await app.purchases();

    await app.notify(provider.failedWebhook(provider.calls[0]!.idempotencyKey, '5044'));
    app.clock.advance(5 * MINUTE);
    await app.purchases();

    const [first, second] = (await card()).attempts;
    expect([first!.status, second!.status]).toEqual(['FAILED', 'SUBMITTED']);
    expect(keys()).toEqual([first!.idempotencyKey, second!.idempotencyKey]);
    await app.notify(provider.issuedWebhook(second!.idempotencyKey));
  });

  it('asks the provider when no eSIM has arrived 10 minutes after it accepted', async () => {
    const app = await startFlow(provider);
    await app.placeOrder(oneCard).expect(200);
    await app.purchases();

    app.clock.advance(10 * MINUTE - 1000);
    await app.purchases();
    expect(provider.lookups).toEqual([]);
    app.clock.advance(1000);
    await app.purchases();
    await app.deliveries();

    const after = await card();
    expect(provider.lookups).toEqual([after.attempts[0]!.channelOrderNo]);
    expect([after.status, after.lpa]).toEqual(['DELIVERED', provider.sales.get(after.attempts[0]!.idempotencyKey)!.lpa]);
  });

  it('does not trust a refusal after the process died during a call: it may have bought', async () => {
    const app = await startFlow(provider);
    await app.placeOrder(oneCard).expect(200);
    provider.script.push(async (input) => {
      provider.sell(input);
      throw new Error('the process died');
    });
    reject('5044');

    await expect(app.purchases()).rejects.toThrow('the process died');
    app.clock.advance(2 * MINUTE);
    await app.purchases();

    const key = (await card()).attempts[0]!.idempotencyKey;
    expect(keys()).toEqual([key, key]);
    expect([(await card()).status, (await card()).attempts.length]).toEqual(['ISSUED', 1]);
  });

  it.each([
    ['before', false],
    ['after', true],
  ])('recovers by itself when the process dies %s calling the provider', async (_, bought) => {
    const app = await startFlow(provider);
    await app.placeOrder(oneCard).expect(200);
    provider.script.push(async (input) => {
      if (bought) provider.sell(input);
      throw new Error('the process died');
    });

    await expect(app.purchases()).rejects.toThrow('the process died');
    app.clock.advance(2 * MINUTE);
    await app.purchases();

    const key = (await card()).attempts[0]!.idempotencyKey;
    expect(keys()).toEqual([key, key]);
    expect(provider.sales.size).toBe(1);
    await app.notify(provider.issuedWebhook(key));
  });
});

describe('an admin retry', () => {
  it.each(['QUEUED', 'PURCHASING', 'ISSUED', 'DELIVERED', 'CANCELLED', 'REFUNDED'] as const)(
    'is refused for a card that is %s',
    async (status) => {
      const app = await startFlow(provider);
      await app.placeOrder(oneCard).expect(200);
      const { id } = await card();
      await db.esimUnit.update({ where: { id }, data: { status } });
      // As stopping a card does: its purchase not started yet is cancelled with it.
      if (status === 'CANCELLED') await db.providerOrder.updateMany({ where: { esimUnitId: id }, data: { status: 'CANCELLED', activeUnitId: null, nextRunAt: null } });

      await expect(app.admin.retry(id)).rejects.toThrow(`Card ${id} is ${status}: only a failed card can be retried`);

      expect((await card()).attempts).toHaveLength(1);
    },
  );
});
