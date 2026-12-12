import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { seedChina } from './support/catalogue.js';
import { useTestDatabase } from './support/database.js';
import { FakeProvider } from './support/fake-provider.js';
import { cardsOf, MINUTE, oneCard, startFlow, twoCards } from './support/flow.js';
import { assertInvariants } from './support/invariants.js';

const db = useTestDatabase();
let provider: FakeProvider;
const card = async () => (await cardsOf(db))[0]!;
const statuses = async () => {
  const c = await card();
  return [c.providerOrderStatus, c.providerOrderStatusAt?.toISOString(), c.profileState, c.profileStateAt?.toISOString()];
};

beforeEach(async () => {
  provider = new FakeProvider();
  await seedChina(db);
});
afterEach(() => assertInvariants(db, provider));

/** An order whose one card has its eSIM. Returns the key of its purchase. */
async function cardWithEsim() {
  const app = await startFlow(provider);
  await app.placeOrder(oneCard).expect(200);
  await app.purchases();
  const key = provider.calls[0]!.idempotencyKey;
  await app.notify(provider.issuedWebhook(key));
  return { app, key };
}

describe('provider status webhooks', () => {
  it("record the card's order status and profile state, with their times", async () => {
    const { app, key } = await cardWithEsim();

    await app.notify(provider.profileWebhook(key, 'Installed', '2026-01-16T09:00:00Z'));
    await app.notify(provider.orderStatusWebhook(key, 'INUSE', '2026-01-16T10:00:00Z'));

    expect(await statuses()).toEqual(['INUSE', '2026-01-16T10:00:00.000Z', 'Installed', '2026-01-16T09:00:00.000Z']);
  });

  it('never let an older status replace a newer one', async () => {
    const { app, key } = await cardWithEsim();
    await app.notify(provider.orderStatusWebhook(key, 'USED', '2026-01-17T10:00:00Z'));
    await app.notify(provider.profileWebhook(key, 'Enabled', '2026-01-17T10:00:00Z'));

    await app.notify(provider.orderStatusWebhook(key, 'INUSE', '2026-01-16T10:00:00Z'));
    await app.notify(provider.profileWebhook(key, 'Installed', '2026-01-16T09:00:00Z'));

    expect(await statuses()).toEqual(['USED', '2026-01-17T10:00:00.000Z', 'Enabled', '2026-01-17T10:00:00.000Z']);
    expect(await db.inboundEvent.count({ where: { processedAt: null } })).toBe(0);
  });

  it('never let a status of the same time that says an eSIM was used less replace one that says more', async () => {
    const { app, key } = await cardWithEsim();
    const at = '2026-01-16T10:00:00Z';
    await app.notify(provider.orderStatusWebhook(key, 'INUSE', at));
    await app.notify(provider.profileWebhook(key, 'Installed', at));

    await app.notify(provider.orderStatusWebhook(key, 'NOTACTIVE', at));
    await app.notify(provider.profileWebhook(key, 'Released', at));
    expect(await statuses()).toEqual(['INUSE', '2026-01-16T10:00:00.000Z', 'Installed', '2026-01-16T10:00:00.000Z']);

    // Along the eSIM's life: in use, used up, ended. A step back at the same time never stands.
    // The same moment written another way each time, so that no notice repeats an earlier one.
    const steps = [
      ['USED', 'USED', '2026-01-16T18:00:00+08:00'],
      ['INUSE', 'USED', '2026-01-16T10:00:00.0Z'],
      ['TERMINATION', 'TERMINATION', '2026-01-16T10:00:00.00Z'],
      ['INUSE', 'TERMINATION', '2026-01-16T10:00:00.000Z'],
      ['NOTACTIVE', 'TERMINATION', '2026-01-16T11:00:00+01:00'],
    ];
    for (const [status, stands, sameTime] of steps) {
      await app.notify(provider.orderStatusWebhook(key, status!, sameTime!));
      expect((await statuses())[0], `${status} after the others`).toBe(stands);
    }
  });

  it.each([
    ['of the same time', 0],
    ['newer', 1000],
  ])('keep a notice of use %s when an earlier one about more cards is tried again', async (_, offset) => {
    const app = await startFlow(provider);
    await app.placeOrder(twoCards).expect(200);
    await app.purchases();
    const [first, second] = provider.calls.map((call) => call.idempotencyKey);
    await app.notify(provider.issuedWebhook(first!));
    const used = async () => (await cardsOf(db)).map((c) => c.providerOrderStatus);
    const at = new Date('2026-01-16T10:00:00Z').getTime();

    // About both cards: the second card's eSIM has not come, so it is tried again later.
    await app.notify(provider.orderStatusWebhook([first!, second!], 'NOTACTIVE', new Date(at).toISOString()));
    await app.notify(provider.orderStatusWebhook(first!, 'INUSE', new Date(at + offset).toISOString()));
    await app.notify(provider.issuedWebhook(second!));
    app.clock.advance(MINUTE);
    await app.events();

    expect(await used()).toEqual(['INUSE', 'NOTACTIVE']);
    expect(await db.inboundEvent.count({ where: { processedAt: null } })).toBe(0);
    expect(provider.calls).toHaveLength(2);
  });

  it('are tried again later when they come before the eSIM itself', async () => {
    const app = await startFlow(provider);
    await app.placeOrder(oneCard).expect(200);
    await app.purchases();
    const key = provider.calls[0]!.idempotencyKey;

    await app.notify(provider.orderStatusWebhook(key, 'NOTACTIVE', '2026-01-15T04:00:06Z'));
    expect(await db.inboundEvent.count({ where: { processedAt: null, nextRunAt: { not: null } } })).toBe(1);
    await app.notify(provider.issuedWebhook(key));
    app.clock.advance(MINUTE);
    await app.events();

    expect((await statuses()).slice(0, 2)).toEqual(['NOTACTIVE', '2026-01-15T04:00:06.000Z']);
    expect(await db.inboundEvent.count({ where: { processedAt: null } })).toBe(0);
  });

  it('record each card they are about at once, and try again later only for one whose eSIM has not come yet', async () => {
    const app = await startFlow(provider);
    await app.placeOrder(twoCards).expect(200);
    await app.purchases();
    const [first, second] = provider.calls.map((call) => call.idempotencyKey);
    await app.notify(provider.issuedWebhook(first!));
    const used = async () => (await cardsOf(db)).map((c) => c.providerOrderStatus);

    // One webhook about both cards: the second card's eSIM has not reached us.
    await app.notify(provider.orderStatusWebhook([first!, second!], 'INUSE', '2026-01-16T10:00:00Z'));
    expect(await used()).toEqual(['INUSE', null]);
    expect(await db.inboundEvent.count({ where: { processedAt: null, nextRunAt: { not: null } } })).toBe(1);

    await app.notify(provider.issuedWebhook(second!));
    app.clock.advance(MINUTE);
    await app.events();
    expect(await used()).toEqual(['INUSE', 'INUSE']);
    expect(provider.calls).toHaveLength(2);
    expect(await db.inboundEvent.count({ where: { processedAt: null } })).toBe(0);
  });

  it('about an extra eSIM change no card', async () => {
    const app = await startFlow(provider);
    await app.placeOrder(oneCard).expect(200);
    provider.script.push(async (input) => {
      provider.sell(input);
      return { kind: 'rejected', code: '5044' };
    });
    await app.purchases();
    app.clock.advance(5 * MINUTE);
    await app.purchases();
    const [first, second] = provider.calls.map((call) => call.idempotencyKey);
    await app.notify(provider.issuedWebhook(second!));
    await app.notify(provider.issuedWebhook(first!)); // extra

    await app.notify(provider.orderStatusWebhook(first!, 'INUSE', '2026-01-16T10:00:00Z'));

    expect((await statuses())[0]).toBeNull();
    expect(await db.inboundEvent.count({ where: { processedAt: null } })).toBe(0);
  });
});
