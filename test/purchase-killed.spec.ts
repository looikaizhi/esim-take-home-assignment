import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, expect, it } from 'vitest';
import { startFakeProvider, type FakeProvider, type Misbehaviour } from '../fake-server/fake-provider.js';
import { webhooks, type FakeSale } from '../fake-server/provider-webhooks.js';
import type { ProviderOrder } from '../src/generated/prisma/client.js';
import { HttpProviderGateway } from '../src/provider/http-provider.js';
import { seedChina } from './support/catalogue.js';
import { useTestDatabase } from './support/database.js';
import { providerSecret } from './support/fake-provider.js';
import { cardsOf, MINUTE, oneCard, startFlow } from './support/flow.js';
import { assertInvariants } from './support/invariants.js';
import { signal } from './support/signal.js';

const db = useTestDatabase();
const root = join(import.meta.dirname, '..');
let worker: string;

// The worker is a real process of its own, so that it can be killed. Compiled here, under
// node_modules so that it finds the packages, rather than relying on an earlier build.
beforeAll(() => {
  const cache = join(root, 'node_modules', '.cache');
  mkdirSync(cache, { recursive: true });
  const out = mkdtempSync(join(cache, 'purchase-worker-'));
  const cleanup = () => rmSync(out, { recursive: true, force: true });
  try {
    // The options of tsconfig.json that matter to the compiled code.
    execFileSync(process.execPath, [
      join(root, 'node_modules/typescript/bin/tsc'), '--ignoreConfig', '--noCheck', '--module', 'nodenext',
      '--target', 'es2023', '--experimentalDecorators', '--emitDecoratorMetadata',
      '--rootDir', root, '--outDir', out, join(root, 'test/support/purchase-worker.ts'),
    ], { stdio: 'inherit' });
    worker = join(out, 'test/support/purchase-worker.js');
  } catch (error) {
    cleanup();
    throw error;
  }
  return cleanup;
}, 30_000);

interface Takeover {
  app: Awaited<ReturnType<typeof startFlow>>;
  fake: FakeProvider;
  attempt: ProviderOrder;
  sale: FakeSale;
  issued: ReturnType<typeof webhooks.issued>;
}

/**
 * A website order is placed, and a worker process buying its card is killed once the provider
 * has sold the eSIM but before it answers. `takeOver` then runs in a new process, on the same
 * database, against a provider that answers the same key tried again with `retried` and sends no
 * webhook by itself. Whatever the order of events, there is one eSIM, bought once, delivered.
 */
async function afterAKilledPurchase(retried: Misbehaviour, takeOver: (taken: Takeover) => Promise<void>) {
  await seedChina(db);
  const sold = signal();
  const answer = signal();
  const fake = await startFakeProvider({
    accountId: 'TEST', secret: providerSecret, callbackUrl: '',
    afterSale: async () => {
      sold.release();
      await answer.reached;
    },
  });
  fake.misbehave('never-notify', retried);
  try {
    const gateway = new HttpProviderGateway({ baseUrl: fake.url, accountId: 'TEST', secret: providerSecret, timeoutMs: 30_000 });
    const intake = await startFlow(gateway);
    const { body } = await intake.placeOrder(oneCard).expect(200);
    const child = fork(worker, [fake.url], { execArgv: [] });
    const exit = once(child, 'exit');
    try {
      await Promise.race([sold.reached, exit]);
      expect(fake.sales.size).toBe(1);
      const card = (await cardsOf(db))[0]!;
      expect(card).toMatchObject({ status: 'PURCHASING', iccid: null });
      expect(card.attempts[0]).toMatchObject({ status: 'PENDING', tries: 1, providerOrderNo: null });
      expect(child.kill('SIGKILL')).toBe(true);
      expect(await exit).toEqual([null, 'SIGKILL']);
    } finally {
      // Gone, with its database connections, before anything else runs.
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
        await exit;
      }
      answer.release();
    }

    const app = await startFlow(gateway);
    const attempt = await db.providerOrder.findFirstOrThrow();
    const sale = fake.sales.get(attempt.idempotencyKey)!;
    expect(sale.channelOrderNo).toBe(attempt.channelOrderNo);
    const issued = webhooks.issued(sale, providerSecret);
    await takeOver({ app, fake, attempt, sale, issued });
    await app.notify(issued); // the same webhook again
    await app.deliveries();

    expect(fake.sales.size).toBe(1);
    for (const call of fake.createCalls) {
      expect(call).toEqual({
        idempotencyKey: attempt.idempotencyKey, channelOrderNo: attempt.channelOrderNo, productCode: attempt.productCode,
      });
    }
    expect(await db.providerOrder.count()).toBe(1);
    expect(await db.providerOrder.findFirstOrThrow()).toMatchObject({
      id: attempt.id, status: 'ISSUED', iccid: sale.iccid, channelOrderNo: sale.channelOrderNo,
    });
    expect(await db.inboundEvent.count({ where: { source: 'PROVIDER' } })).toBe(1);
    // RM 14.88 paid, less 3% gateway fee (0.4464, so 0.45), less USD 2.48 x 4.00 for the one eSIM
    const order = await db.order.findFirstOrThrow();
    const ledger = await db.financeEntry.findMany({ orderBy: { ref: 'asc' } });
    expect(ledger.map((e) => [e.ref, e.amountMyr.toFixed(2)])).toEqual([
      [`buyer-paid:${order.id}`, '14.88'],
      [`esim-cost:${attempt.id}`, '-9.92'],
      [`gateway-fee:${order.id}`, '-0.45'],
    ]);
    expect((await cardsOf(db))[0]).toMatchObject({ status: 'DELIVERED', iccid: sale.iccid });
    const page = await app.orderPage(body.orderPage).expect(200);
    expect(page.body.cards).toMatchObject([{ status: 'ready', iccid: sale.iccid, lpa: sale.lpa }]);
    await assertInvariants(db, fake);
  } finally {
    answer.release();
    await fake.close();
  }
}

it.each([
  ['refused', 'lookup'],
  ['refused', 'webhook'],
  ['accepted', 'webhook'],
] as const)('a process killed after the provider sold the eSIM, retry %s: with a lookup outstanding, the %s arrives first', async (retry, first) => {
  const reply = retry === 'accepted' ? 'never-notify' : { reply: { code: '5000', subCode: '4010' } };
  await afterAKilledPurchase(reply, async ({ app, fake, attempt, sale, issued }) => {
    const lookups: string[] = [];
    const lookedUp = signal();
    const lookupAnswer = signal();
    await app.purchases();
    expect(fake.createCalls).toHaveLength(1); // not before the 2 minutes are up
    app.clock.advance(2 * MINUTE);
    if (retry === 'accepted') {
      await app.purchases();
      expect(await db.providerOrder.findFirstOrThrow()).toMatchObject({ status: 'SUBMITTED', providerOrderNo: sale.orderNo });
      app.clock.advance(10 * MINUTE);
    }
    fake.options.beforeLookupReply = async (channelOrderNo) => {
      lookups.push(channelOrderNo);
      lookedUp.release();
      await lookupAnswer.reached;
    };
    const takeover = app.purchases();
    try {
      await Promise.race([lookedUp.reached, takeover]);
      expect(lookups).toEqual([attempt.channelOrderNo]);
      expect((await cardsOf(db))[0]).toMatchObject({ status: 'PURCHASING', iccid: null });
      if (first === 'webhook') {
        await app.notify(issued);
        expect((await cardsOf(db))[0]).toMatchObject({ status: 'ISSUED', iccid: sale.iccid });
        expect(await db.financeEntry.count({ where: { source: 'PROVIDER_COST' } })).toBe(1);
      }
    } finally {
      lookupAnswer.release();
      await takeover;
    }
    expect((await cardsOf(db))[0]!.iccid).toBe(sale.iccid);
    if (first === 'lookup') await app.notify(issued);
    await app.deliveries();

    expect(fake.createCalls.map((c) => c.idempotencyKey)).toEqual([attempt.idempotencyKey, attempt.idempotencyKey]);
    expect(await db.providerOrder.findFirstOrThrow()).toMatchObject({ tries: 2 });
  });
}, 30_000);

it.each([
  ['the lookup 10 minutes later', 'lookup-first'],
  ['the webhook', 'webhook-first'],
  ['the webhook, before any retry,', 'webhook-before-retry'],
])('a process killed after the provider sold the eSIM, the same key accepted again: the next one delivers it, %s coming first', async (_, mode) => {
  // Accepted as the provider promises: the same order again.
  await afterAKilledPurchase('never-notify', async ({ app, fake, attempt, sale, issued }) => {
    if (mode === 'webhook-before-retry') {
      await app.notify(issued);
      expect((await cardsOf(db))[0]).toMatchObject({ status: 'ISSUED', iccid: sale.iccid });
    }
    app.clock.advance(2 * MINUTE);
    await app.purchases();
    const keys = mode === 'webhook-before-retry' ? [attempt.idempotencyKey] : [attempt.idempotencyKey, attempt.idempotencyKey];
    expect(fake.createCalls.map((c) => c.idempotencyKey)).toEqual(keys);
    if (mode !== 'webhook-before-retry') {
      expect(await db.providerOrder.findFirstOrThrow()).toMatchObject({ status: 'SUBMITTED', providerOrderNo: sale.orderNo, tries: 2, outcomeUnknown: true });
      expect((await cardsOf(db))[0]).toMatchObject({ status: 'PURCHASING', iccid: null });
    }
    if (mode === 'lookup-first') {
      app.clock.advance(10 * MINUTE);
      await app.purchases();
      expect((await cardsOf(db))[0]!.iccid).toBe(sale.iccid);
    }
    await app.notify(issued);
    expect((await cardsOf(db))[0]!.iccid).toBe(sale.iccid);
    await app.deliveries();
    app.clock.advance(10 * MINUTE);
    await app.purchases(); // nothing left to buy or look up
    expect(fake.createCalls).toHaveLength(keys.length);
    expect(await db.providerOrder.findFirstOrThrow()).toMatchObject({ providerOrderNo: sale.orderNo });
  });
}, 30_000);
