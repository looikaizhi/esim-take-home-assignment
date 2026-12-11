import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { DeliveryJob } from '../src/fulfilment/delivery-job.js';
import { ProviderEventsJob } from '../src/fulfilment/provider-events-job.js';
import { PurchaseJob } from '../src/fulfilment/purchase-job.js';
import { startApp, testWebsiteKey } from './support/app.js';
import { seedChina } from './support/catalogue.js';
import { useTestDatabase } from './support/database.js';
import { FakeProvider, signed } from './support/fake-provider.js';
import { assertInvariants } from './support/invariants.js';

const db = useTestDatabase();
let provider: FakeProvider;

const order = {
  orderId: 'W1001',
  placedAt: '2026-01-15T03:58:00Z',
  paidAt: '2026-01-15T03:59:00Z',
  totalPaidMyr: '102.84',
  items: [
    { itemId: '1', sku: 'WEB-CN-DAY-1GB-03D', quantity: 2, unitPriceMyr: '14.88' },
    { itemId: '2', sku: 'WEB-CN-DAY-UNL-04D', quantity: 1, unitPriceMyr: '73.08' },
  ],
};
const oneCard = { ...order, orderId: 'W1002', totalPaidMyr: '14.88', items: [{ ...order.items[0]!, quantity: 1 }] };

async function start() {
  const started = await startApp({ provider });
  onTestFinished(() => started.app.close());
  const api = () => request(started.app.getHttpServer());
  return {
    ...started,
    placeOrder: (body: object, key = testWebsiteKey) => api().post('/website/orders').set('x-api-key', key).send(body),
    sendWebhook: (raw: string) => api().post('/webhooks/provider').set('content-type', 'application/json').send(raw),
    orderPage: (path: string) => api().get(path),
    purchases: () => started.app.get(PurchaseJob).runOnce(),
    events: () => started.app.get(ProviderEventsJob).runOnce(),
    deliveries: () => started.app.get(DeliveryJob).runOnce(),
  };
}

/** Cards with their attempt, in order: item, then position in the item. */
const cards = () =>
  db.esimUnit.findMany({
    include: { attempts: true, orderItem: true },
    orderBy: [{ orderItem: { externalItemId: 'asc' } }, { seq: 'asc' }],
  });

beforeEach(async () => {
  provider = new FakeProvider();
  await seedChina(db);
});
afterEach(() => assertInvariants(db, provider));

describe('a website order', () => {
  it('saves one card per unit, each with its own idempotency key, before calling the provider', async () => {
    const app = await start();

    const response = await app.placeOrder(order).expect(200);

    expect(response.body).toEqual({ orderId: 'W1001', orderPage: expect.stringMatching(/^\/orders\/[\w-]{43}$/) });
    const saved = await cards();
    expect(saved.map((card) => [card.orderItem.sellerSku, card.seq, card.status])).toEqual([
      ['WEB-CN-DAY-1GB-03D', 1, 'QUEUED'],
      ['WEB-CN-DAY-1GB-03D', 2, 'QUEUED'],
      ['WEB-CN-DAY-UNL-04D', 1, 'QUEUED'],
    ]);
    const keys = saved.map((card) => card.attempts[0]!.idempotencyKey);
    expect(new Set(keys).size).toBe(3);
    expect(provider.calls).toEqual([]);

    await app.purchases();

    expect(provider.calls.map((call) => [call.idempotencyKey, call.productCode])).toEqual([
      [keys[0], 'A-0047-ES-AU-K7-MQ-D-3D/60D-1GB'],
      [keys[1], 'A-0047-ES-AU-K7-MQ-D-3D/60D-1GB'],
      [keys[2], 'A-0047-ES-AU-K7-MQ-D-4D/60D-unlimited'],
    ]);
    expect((await cards()).map((card) => [card.status, card.attempts[0]!.status])).toEqual([
      ['PURCHASING', 'SUBMITTED'],
      ['PURCHASING', 'SUBMITTED'],
      ['PURCHASING', 'SUBMITTED'],
    ]);

    for (const key of keys) await app.sendWebhook(provider.issuedWebhook(key!)).expect(200);
    await app.events();
  });

  it('gives each eSIM to its own card, records its cost, and shows it on the order page', async () => {
    const app = await start();
    const { orderPage } = (await app.placeOrder(order).expect(200)).body;
    await app.purchases();
    const keys = (await cards()).map((card) => card.attempts[0]!.idempotencyKey);

    // The provider notifies in its own order.
    for (const key of [...keys].reverse()) {
      await app.sendWebhook(provider.issuedWebhook(key)).expect(200, { code: '0000', msg: 'success' });
    }
    await app.events();
    await app.deliveries();

    const sale = (index: number) => provider.sales.get(keys[index]!)!;
    const page = await app.orderPage(orderPage).expect(200);
    expect(page.body).toEqual({
      orderId: 'W1001',
      cards: [
        { card: 'Card 1 of 2', plan: 'China 1GB/Day · 3 Days', status: 'ready', iccid: sale(0).iccid, lpa: sale(0).lpa, latestActivationAt: '2026-03-16T04:00:03.000Z' },
        { card: 'Card 2 of 2', plan: 'China 1GB/Day · 3 Days', status: 'ready', iccid: sale(1).iccid, lpa: sale(1).lpa, latestActivationAt: '2026-03-16T04:00:03.000Z' },
        { card: 'Card 1 of 1', plan: 'China Unlimited · 4 Days', status: 'ready', iccid: sale(2).iccid, lpa: sale(2).lpa, latestActivationAt: '2026-03-16T04:00:03.000Z' },
      ],
    });

    // Each card's cost: USD x 4.00, at the rate saved when the order arrived.
    const ledger = await db.financeEntry.findMany();
    const row = (cardId: string) => {
      const e = ledger.find((entry) => entry.esimUnitId === cardId)!;
      return [e.source, e.label, e.amount.toFixed(2), e.currency, e.fxRate?.toFixed(2), e.amountMyr.toFixed(2)];
    };
    expect(ledger).toHaveLength(3);
    expect((await cards()).map((card) => row(card.id))).toEqual([
      ['PROVIDER_COST', 'eSIM cost', '-2.48', 'USD', '4.00', '-9.92'],
      ['PROVIDER_COST', 'eSIM cost', '-2.48', 'USD', '4.00', '-9.92'],
      ['PROVIDER_COST', 'eSIM cost', '-12.18', 'USD', '4.00', '-48.72'],
    ]);
  });

  it('returns the first answer when the same order comes again, and 409 when its content differs', async () => {
    const app = await start();
    const first = (await app.placeOrder(order).expect(200)).body;

    expect((await app.placeOrder(order).expect(200)).body).toEqual(first);
    await app.placeOrder({ ...order, items: [{ ...order.items[0]!, quantity: 3 }, order.items[1]] }).expect(409);
    await app.placeOrder({ ...order, totalPaidMyr: '100.00' }).expect(409);

    expect(await db.order.count()).toBe(1);
    expect(await db.esimUnit.count()).toBe(3);
  });

  it.each([['no key', undefined], ['a wrong key', 'wrong']])('is refused with %s', async (_, key) => {
    const app = await start();
    const call = key === undefined ? request(app.app.getHttpServer()).post('/website/orders').send(order) : app.placeOrder(order, key);
    await call.expect(401);
    expect(await db.order.count()).toBe(0);
  });

  it('handles an eSIM that arrives before the provider has answered the purchase', async () => {
    const app = await start();
    await app.placeOrder(oneCard).expect(200);
    provider.script.push(async (input) => {
      const sale = provider.sell(input);
      await app.sendWebhook(provider.issuedWebhook(input.idempotencyKey)).expect(200);
      await app.events();
      return { kind: 'accepted', providerOrderNo: sale.orderNo };
    });

    await app.purchases();

    const [card] = await cards();
    expect([card!.status, card!.attempts[0]!.status, card!.attempts[0]!.providerOrderNo]).toEqual([
      'ISSUED',
      'ISSUED',
      'PV20260115000000001',
    ]);
    await app.deliveries();
    expect((await cards())[0]!.status).toBe('DELIVERED');
  });

  it('tries again with the same key when the answer is unknown, and buys one eSIM', async () => {
    const app = await start();
    await app.placeOrder(oneCard).expect(200);
    // The provider takes the order, but its answer never reaches us.
    provider.script.push(async (input) => {
      provider.sell(input);
      return { kind: 'unknown', reason: 'timed out' };
    });

    await app.purchases();
    const [waiting] = await cards();
    expect([waiting!.status, waiting!.attempts[0]!.status, waiting!.attempts[0]!.outcomeUnknown]).toEqual(['PURCHASING', 'PENDING', true]);

    await app.purchases(); // too early: nothing happens
    app.clock.advance(2 * 60_000);
    await app.purchases();

    const key = waiting!.attempts[0]!.idempotencyKey;
    expect(provider.calls.map((call) => call.idempotencyKey)).toEqual([key, key]);
    expect(provider.sales.size).toBe(1);
    await app.sendWebhook(provider.issuedWebhook(key)).expect(200);
    await app.events();
    await app.deliveries();
    const [card] = await cards();
    expect([card!.status, card!.attempts.length]).toEqual(['DELIVERED', 1]);
  });

  it('accepts the eSIM whatever form the provider gives its activation time and ICCID', async () => {
    const app = await start();
    await app.placeOrder(oneCard).expect(200);
    await app.purchases();
    const key = (await cards())[0]!.attempts[0]!.idempotencyKey;
    const body = JSON.parse(provider.issuedWebhook(key));
    delete body.sign;
    body.data.orderInfo.latestActivationTime = '2026-03-16T12:00:03+08:00';

    await app.sendWebhook(signed(body)).expect(200);
    await app.events();

    expect((await cards())[0]!.latestActivationAt?.toISOString()).toBe('2026-03-16T04:00:03.000Z');
  });

  it('gives one card, one cost and one delivery for a notification that comes three times', async () => {
    const app = await start();
    await app.placeOrder(oneCard).expect(200);
    await app.purchases();
    const key = (await cards())[0]!.attempts[0]!.idempotencyKey;

    await app.sendWebhook(provider.issuedWebhook(key)).expect(200);
    await app.events();
    await app.deliveries();
    const delivered = (await cards())[0]!;

    app.clock.advance(60_000);
    await app.sendWebhook(provider.issuedWebhook(key)).expect(200); // the same body again
    await app.sendWebhook(provider.issuedWebhook(key, '2026-01-15T04:01:05Z')).expect(200); // resent later
    await app.sendWebhook(provider.issuedWebhook(key, '2026-01-15T04:01:10Z')).expect(200); // and again
    await app.events();
    await app.deliveries();

    expect(await db.inboundEvent.count()).toBe(3);
    expect(await db.inboundEvent.count({ where: { processedAt: null } })).toBe(0);
    expect(await db.financeEntry.count()).toBe(1);
    const card = (await cards())[0]!;
    expect([card.status, card.iccid, card.deliveredAt]).toEqual(['DELIVERED', delivered.iccid, delivered.deliveredAt]);
  });

  it('records the cost of an eSIM even when its card no longer wants one', async () => {
    const app = await start();
    await app.placeOrder(oneCard).expect(200);
    await app.purchases();
    const [card] = await cards();
    await db.esimUnit.update({ where: { id: card!.id }, data: { status: 'CANCELLED' } }); // refunded meanwhile

    await app.sendWebhook(provider.issuedWebhook(card!.attempts[0]!.idempotencyKey)).expect(200);
    await app.events();
    await app.deliveries();

    const after = (await cards())[0]!;
    expect([after.status, after.iccid, after.attempts[0]!.status]).toEqual(['CANCELLED', null, 'EXTRA']);
    const [cost] = await db.financeEntry.findMany();
    expect([cost!.esimUnitId, cost!.amount.toFixed(2), cost!.amountMyr.toFixed(2)]).toEqual([card!.id, '-2.48', '-9.92']);
  });
});

describe('the order page', () => {
  it('opens only with its random token, and shows a QR code only once the card is delivered', async () => {
    const app = await start();
    const { orderPage } = (await app.placeOrder(oneCard).expect(200)).body;
    await app.purchases();
    await app.sendWebhook(provider.issuedWebhook((await cards())[0]!.attempts[0]!.idempotencyKey)).expect(200);
    await app.events();

    expect((await app.orderPage(orderPage).expect(200)).body.cards).toEqual([
      { card: 'Card 1 of 1', plan: 'China 1GB/Day · 3 Days', status: 'preparing' },
    ]);
    await app.orderPage('/orders/W1002').expect(404); // the order id is not enough
    await app.orderPage(`${orderPage.slice(0, -1)}x`).expect(404);
  });
});

describe('POST /webhooks/provider', () => {
  const event = {
    code: '0000',
    msg: 'success',
    timestamp: '2026-01-15T04:00:05Z',
    data: { eventType: 5, businessType: 'ESIM', data: [{ iccid: '8997250230000000001', orderStatus: 'INUSE' }] },
  };

  it('stores a signed event, then answers as the provider expects', async () => {
    const app = await start();
    const response = await app.sendWebhook(signed(event)).expect(200);
    expect(response.text).toBe('{"code":"0000","msg":"success"}');
    expect(await db.inboundEvent.count()).toBe(1);
  });

  it('refuses an event whose signature does not match, and stores nothing', async () => {
    const app = await start();
    await app.sendWebhook(signed(event).replace('INUSE', 'USED')).expect(401);
    expect(await db.inboundEvent.count()).toBe(0);
  });

  it('refuses a signed event of a shape it does not know, and stores nothing', async () => {
    const app = await start();
    await app.sendWebhook(signed({ ...event, data: { eventType: 1, businessType: 'ESIM' } })).expect(400);
    expect(await db.inboundEvent.count()).toBe(0);
  });

  it('does not answer success when the event cannot be stored', async () => {
    const app = await start();
    await db.$executeRawUnsafe(`CREATE FUNCTION refuse() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'disk full'; END $$ LANGUAGE plpgsql`);
    await db.$executeRawUnsafe(`CREATE TRIGGER refuse BEFORE INSERT ON "InboundEvent" FOR EACH ROW EXECUTE FUNCTION refuse()`);
    onTestFinished(async () => {
      await db.$executeRawUnsafe('DROP FUNCTION refuse() CASCADE');
    });

    const response = await app.sendWebhook(signed(event));

    expect(response.status).toBe(500);
    expect(response.text).not.toContain('0000');
  });
});
