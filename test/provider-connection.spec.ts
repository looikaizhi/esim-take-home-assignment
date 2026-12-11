import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { startFakeProvider, type FakeProvider } from '../fake-server/fake-provider.js';
import { HttpProviderGateway } from '../src/provider/http-provider.js';
import { seedChina } from './support/catalogue.js';
import { useTestDatabase } from './support/database.js';
import { providerSecret } from './support/fake-provider.js';
import { cardsOf, MINUTE, oneCard, startFlow } from './support/flow.js';
import { assertInvariants } from './support/invariants.js';

// The system with its real provider client, against the fake provider server over HTTP.
const db = useTestDatabase();
let fake: FakeProvider;
const card = async () => (await cardsOf(db))[0]!;
const keys = () => fake.createCalls.map((call) => call.idempotencyKey);

beforeEach(async () => {
  await seedChina(db);
  fake = await startFakeProvider({ accountId: 'CHANNEL_001', secret: providerSecret, callbackUrl: '', lateAfterMs: 1_000 });
  onTestFinished(() => fake.close());
});
afterEach(() => assertInvariants(db, fake));

async function start() {
  const client = new HttpProviderGateway({ baseUrl: fake.url, accountId: 'CHANNEL_001', secret: providerSecret, timeoutMs: 300 });
  const flow = await startFlow(client);
  await flow.app.listen(0, '127.0.0.1');
  const { port } = (flow.app.getHttpServer() as unknown as Server).address() as AddressInfo;
  fake.options.callbackUrl = `http://127.0.0.1:${port}/webhooks/provider`;
  await flow.placeOrder(oneCard).expect(200);
  return flow;
}

describe('with the fake provider server', () => {
  it('takes a website order to its QR code', async () => {
    const app = await start();
    const { orderPage } = (await app.placeOrder(oneCard).expect(200)).body;

    await app.purchases();
    await fake.settled();
    await app.events();
    await app.deliveries();

    const [sale] = [...fake.sales.values()];
    const page = await app.orderPage(orderPage).expect(200);
    expect(page.body.cards).toEqual([
      { id: expect.any(String), card: 'Card 1 of 1', plan: 'China 1GB/Day · 3 Days', status: 'ready', iccid: sale!.iccid, lpa: sale!.lpa, latestActivationAt: '2026-03-16T04:00:03.000Z' },
    ]);
    // USD 2.48 x 4.00
    const ledger = await db.financeEntry.findMany({ where: { source: 'PROVIDER_COST' } });
    expect(ledger.map((e) => [e.source, e.amount.toFixed(2), e.currency, e.amountMyr.toFixed(2)])).toEqual([
      ['PROVIDER_COST', '-2.48', 'USD', '-9.92'],
    ]);
  });

  it('handles the eSIM arriving before the answer to the purchase', async () => {
    const app = await start();
    fake.misbehave('notify-first');

    await app.purchases();
    await app.events();

    const after = await card();
    expect([after.status, after.attempts[0]!.status]).toEqual(['ISSUED', 'ISSUED']);
  });

  it('asks again with the same key when the answer comes too late, and buys one eSIM', async () => {
    const app = await start();
    fake.misbehave('accept-then-time-out');

    await app.purchases();
    app.clock.advance(2 * MINUTE);
    await app.purchases();
    await fake.settled();
    await app.events();

    expect(keys()).toEqual([keys()[0], keys()[0]]);
    expect([fake.sales.size, (await card()).status]).toEqual([1, 'ISSUED']);
  });

  it('checks with the provider when a late answer is followed by 4010 for the same key', async () => {
    const app = await start();
    fake.misbehave('time-out-then-4010');

    await app.purchases();
    app.clock.advance(2 * MINUTE);
    await app.purchases();

    expect(keys()).toEqual([keys()[0], keys()[0]]);
    expect([fake.sales.size, (await card()).status]).toEqual([1, 'ISSUED']);
  });

  it('takes a success after a failure for the same key, and buys nothing more', async () => {
    const app = await start();
    fake.misbehave('fail-then-succeed');

    await app.purchases();
    await fake.settled();
    await app.events();
    app.clock.advance(60 * MINUTE);
    await app.purchases();

    const after = await card();
    expect(after.attempts.map((a) => a.status)).toEqual(['ISSUED', 'CANCELLED']);
    expect([after.status, fake.createCalls.length]).toEqual(['ISSUED', 1]);
  });

  it('records one eSIM for a notification sent three times', async () => {
    const app = await start();
    fake.misbehave('notify-three-times');

    await app.purchases();
    await fake.settled();
    await app.events();

    expect(await db.inboundEvent.count()).toBe(3);
    expect(await db.financeEntry.count({ where: { source: 'PROVIDER_COST' } })).toBe(1);
  });

  it('finds the eSIM itself when the provider never notifies', async () => {
    const app = await start();
    fake.misbehave('never-notify');

    await app.purchases();
    await fake.settled();
    app.clock.advance(10 * MINUTE);
    await app.purchases();

    expect((await card()).status).toBe('ISSUED');
    expect(await db.inboundEvent.count()).toBe(0);
  });

  it('records the status the provider reports for the eSIM', async () => {
    const app = await start();
    await app.purchases();
    await fake.settled();
    await app.events();

    await fake.setOrderStatus((await card()).iccid!, 'INUSE');
    await app.events();

    expect((await card()).providerOrderStatus).toBe('INUSE');
  });
});
