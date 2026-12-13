import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { expect, it, onTestFinished } from 'vitest';
import { StudioModule } from '../demo/studio/module.js';
import { Markets } from '../demo/studio/markets.js';
import { Simulator } from '../demo/studio/provider.js';
import type { Action, Detail, State } from '../demo/studio/controller.js';
import { useTestDatabase } from './support/database.js';
import { seedChina } from './support/catalogue.js';
import { testConfig } from './support/app.js';
import { HttpProviderGateway } from '../src/provider/http-provider.js';
import { ProviderGateway } from '../src/provider/provider-gateway.js';

const db = useTestDatabase();
const path = '/admin/api/studio';
async function start() {
  await seedChina(db);
  const config = { ...testConfig() };
  const sim = new Simulator();
  await sim.start(config.provider);
  sim.fake.options.lateAfterMs = 1200;
  onTestFinished(() => sim.fake.close());
  config.provider.baseUrl = sim.fake.url;
  const markets = new Markets();
  Object.assign(config, await markets.start(config));
  onTestFinished(() => markets.close());
  const module = await Test.createTestingModule({ imports: [StudioModule.with(config, sim, markets)] })
    .overrideProvider(ProviderGateway)
    .useValue(new HttpProviderGateway({ ...config.provider, timeoutMs: 400 }))
    .compile();
  const app = module.createNestApplication({ rawBody: true });
  await app.listen(0, '127.0.0.1');
  onTestFinished(() => app.close());
  config.publicUrl = await app.getUrl();
  sim.fake.options.callbackUrl = config.publicUrl + '/webhooks/provider';
  await markets.connect(app, config.publicUrl);
  const client = request.agent(app.getHttpServer());
  await client.get(path + '/state').expect(401);
  await client
    .post(path + '/action')
    .send({ type: 'reset' })
    .expect(401);
  await client.post('/admin/api/session').send({ password: config.adminPassword }).expect(204);
  const act = async (a: Action) =>
    (
      await client
        .post(path + '/action')
        .send(a)
        .expect(201)
    ).body as State & { order: string };
  const detail = async (id: string) => (await client.get(path + '/orders/' + id).expect(200)).body as Detail;
  const pay = (qty = 1) => act({ type: 'pay', request: randomUUID(), price: '14.88', sku: 'WEB-CN-DAY-1GB-03D', qty });
  return { act, detail, pay, client };
}

it('links signed events to the actual units, retains one cost each, and removes only the refunded code', async () => {
  const { act, detail, pay, client } = await start();
  await act({ type: 'queue', rules: ['notify-three-times'] });
  const first = await pay(3);
  const order = first.order;
  const o = await detail(order);
  expect([o.calls, o.receipts.length, o.costs, o.profit?.profitMyr]).toEqual([3, 5, 3, '13.54']);
  expect(o.cards.every((c) => c.delivery)).toBe(true);
  expect(JSON.stringify([o, first])).not.toMatch(/LPA:1|qrCode|secret|signature/);
  const { id, iccid } = o.cards[0]!;
  const phone = (action: 'install' | 'connect' | 'stale' | 'failure' | 'exact') => act({ type: 'phone', action, iccid: iccid! });
  await act({ type: 'replay', order });
  await phone('exact');
  const after = await detail(order);
  expect(after.receipts[0]?.status).toBe('Exact duplicate');
  expect(after.cards.map((c) => c.delivery)).toEqual(o.cards.map((c) => c.delivery));
  expect([after.calls, after.costs]).toEqual([3, 3]);
  await phone('install');
  await phone('connect');
  await phone('stale');
  await phone('failure');
  expect((await detail(order)).cards[0]).toMatchObject({ service: 'INUSE', status: 'DELIVERED' });
  await act({ type: 'card', id, action: 'request' });
  const refund = (await detail(order)).cards[0]!.refund!.id;
  await act({ type: 'approve', refund, id, seen: 'used', amount: '8.00' });
  const stopped = await detail(order);
  expect(stopped.cards[0]).toMatchObject({ service: 'TERMINATION', status: 'REFUNDED' });
  expect(stopped.cards[0]!.refund?.credit).toBeUndefined();
  await act({ type: 'credit', id, amount: '1.00' });
  expect((await detail(order)).profit?.profitMyr).toBe('9.54');
  const page = await client.get(o.page).set('accept', 'application/json').expect(200);
  expect(page.body.cards[0].lpa).toBeUndefined();
  expect(page.body.cards.slice(1).every((c: { lpa: string }) => !!c.lpa)).toBe(true);
});

it('recovers a silent sale, advances a timeout without buying twice, and retries a refused unit explicitly', async () => {
  const { act, detail, pay } = await start();
  await act({ type: 'queue', rules: ['never-notify', 'time-out-then-4010', 'low-balance'] });
  const { order } = await pay(3);
  const units = (await detail(order)).cards;
  expect(units.map((c) => c.attempt?.status)).toEqual(['SUBMITTED', 'PENDING', 'FAILED']);
  for (const u of units.slice(0, 2)) await act({ type: 'card', id: u.id, action: 'advance' });
  await act({ type: 'card', id: units[2]!.id, action: 'retry' });
  const final = await detail(order);
  expect(final.cards.every((c) => c.delivery)).toBe(true);
  expect([final.costs, final.calls]).toEqual([3, 5]);
  expect(final.cards[1]!.keys).toEqual(units[1]!.keys);
  expect((await act({ type: 'reset' })).orders).toEqual([]);
  expect(await db.order.count()).toBe(1);
});

it('honours ordered faults, rejects tampered prices, and keeps queue edits separate from checkout', async () => {
  const { act, detail, pay, client } = await start();
  const rules = ['normal', 'notify-first', 'accept-then-time-out', 'fail-then-succeed', 'no-card', 'not-on-sale', 503] as const;
  await act({ type: 'queue', rules: [...rules] });
  await client
    .post(path + '/action')
    .send({ type: 'queue', rules: [399] })
    .expect(400);
  await client
    .post(path + '/action')
    .send({ type: 'pay', request: randomUUID(), price: '0.01', qty: 1, sku: 'WEB-CN-DAY-1GB-03D' })
    .expect(409);
  expect(await db.order.count()).toBe(0);
  const result = await pay(rules.length);
  expect(result.queue).toEqual([]);
  expect(
    result.events
      .filter((e) => e.rule)
      .map((e) => e.rule)
      .reverse(),
  ).toEqual(rules);
  const order = await detail(result.order);
  expect(order.cards.slice(0, 4).map((c) => c.status)).toEqual(Array(4).fill('DELIVERED'));
  expect(order.costs).toBe(4);
  expect(order.cards[4]!.attempt?.due).toBeTruthy();
  expect(order.cards[5]!.attempt?.error).toBe('4013');
  expect(order.cards[6]!.attempt?.status).toBe('PENDING');
  for (const card of [order.cards[4]!, order.cards[6]!]) await act({ type: 'card', action: 'advance', id: card.id });
  expect((await detail(order.id)).costs).toBe(6);
});

for (const shop of ['WEB', 'SP1', 'SP2', 'LZ1'] as const) {
  it(shop + ' accepts a mixed cart once and hides only the selected code during a refund', async () => {
    const { act, detail, client } = await start();
    const cart = {
      type: 'checkout' as const,
      shop,
      request: randomUUID(),
      lines: [
        { sku: shop + '-CN-DAY-1GB-03D', qty: 2, price: '14.88' },
        { sku: shop + '-CN-DATA-5GB-03D', qty: 1, price: '27.84' },
      ],
    };
    await client
      .post(path + '/action')
      .send({ ...cart, lines: [{ ...cart.lines[0], price: '1.00' }] })
      .expect(409);
    expect(await db.order.count()).toBe(0);
    await client
      .post(path + '/action')
      .send({ ...cart, shop: shop === 'WEB' ? 'SP2' : 'WEB' })
      .expect(409);
    const { order } = await act(cart);
    await client
      .post(path + '/action')
      .send({ ...cart, lines: cart.lines.slice(0, 1) })
      .expect(409);
    await act(cart);
    const saved = await detail(order);
    expect([saved.shop, saved.calls, saved.costs, saved.amount, saved.submissions]).toEqual([shop, 3, 3, '57.60', 2]);
    expect(saved.cards.filter((c) => c.delivery)).toHaveLength(3);
    expect(JSON.stringify(saved)).not.toContain('LPA:');
    const ledger = await db.financeEntry.findMany({ where: { orderId: saved.internal, source: 'PROVIDER_COST' } });
    expect(ledger.map((e) => e.amountMyr.toFixed(2)).sort()).toEqual(['-18.56', '-9.92', '-9.92']);
    const { id } = saved.cards.filter((c) => c.sku === cart.lines[0]!.sku)[1]!;
    const visible = async () => {
      const res = await client
        .get(saved.page || path + '/orders/' + order + '/chat')
        .set('accept', 'application/json')
        .expect(200);
      return ((saved.page ? res.body.cards : res.body) as { id: string; lpa?: string }[]).filter((c) => !!c.lpa).map((c) => c.id);
    };
    expect(await visible()).toHaveLength(3);
    await act({ type: 'card', action: 'request', id });
    expect(await visible()).not.toContain(id);
    await act({ type: 'card', action: 'withdraw', id });
    expect(await visible()).toHaveLength(3);
    await act({ type: 'card', action: 'request', id });
    const refund = (await detail(order)).cards.find((c) => c.id === id)!.refund!.id;
    await act({ type: 'approve', refund, id, seen: 'unused' });
    const done = await detail(order);
    expect(done.cards.find((c) => c.id === id)?.refund).toMatchObject({ status: 'APPROVED', amount: '14.88' });
    expect(await visible()).toHaveLength(2);
    expect(await visible()).not.toContain(id);
    expect(done.calls).toBe(3);
  });
}

for (const shop of ['SP1', 'SP2', 'LZ1'] as const) {
  it(shop + ' settles one current order via the platform and keeps its three costs', async () => {
    const { act, detail, client } = await start();
    const checkout = await act({
      type: 'checkout',
      shop,
      request: randomUUID(),
      lines: [{ sku: shop + '-CN-DAY-1GB-03D', qty: 3, price: '14.88' }],
    });
    const order = checkout.order;
    const before = await detail(order);
    expect(before.profit?.estimated).toBe(true);
    const settle = { type: 'settle' as const, order, fee: '7.54' };
    await client
      .post(path + '/action')
      .send({ ...settle, fee: '44.65' })
      .expect(409);
    await act(settle);
    const after = await detail(order);
    expect(after.profit).toMatchObject({ estimated: false, profitMyr: '7.34' });
    expect(after.costs).toBe(3);
    expect(after.calls).toBe(3);
    await client
      .post(path + '/action')
      .send(settle)
      .expect(409);
    await act({ type: 'reset' });
    await client
      .post(path + '/action')
      .send(settle)
      .expect(404);
  });
}
