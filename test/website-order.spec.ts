import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { Prisma } from '../src/generated/prisma/client.js';
import { OrderIntake } from '../src/orders/order-intake.js';
import { Secrets } from '../src/shared/secrets.js';
import { seedChina } from './support/catalogue.js';
import { useTestDatabase } from './support/database.js';
import { FakeProvider, signed } from './support/fake-provider.js';
import { cardsOf, oneCard, order, startFlow } from './support/flow.js';
import { testWebsiteKey } from './support/app.js';
import { assertInvariants } from './support/invariants.js';

const db = useTestDatabase();
let provider: FakeProvider;
const start = () => startFlow(provider);
const cards = () => cardsOf(db);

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
        { id: expect.any(String), card: 'Card 1 of 2', plan: 'China 1GB/Day · 3 Days', status: 'ready', iccid: sale(0).iccid, lpa: sale(0).lpa, latestActivationAt: '2026-03-16T04:00:03.000Z' },
        { id: expect.any(String), card: 'Card 2 of 2', plan: 'China 1GB/Day · 3 Days', status: 'ready', iccid: sale(1).iccid, lpa: sale(1).lpa, latestActivationAt: '2026-03-16T04:00:03.000Z' },
        { id: expect.any(String), card: 'Card 1 of 1', plan: 'China Unlimited · 4 Days', status: 'ready', iccid: sale(2).iccid, lpa: sale(2).lpa, latestActivationAt: '2026-03-16T04:00:03.000Z' },
      ],
      refunds: [],
    });

    // Each card's cost: USD x 4.00, at the rate saved when the order arrived.
    const ledger = await db.financeEntry.findMany({ where: { source: 'PROVIDER_COST' } });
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

  it.each([
    ['101 of one plan', [{ ...oneCard.items[0]!, quantity: 101 }]],
    ['60 and 41 of two', [{ ...oneCard.items[0]!, quantity: 60 }, { ...oneCard.items[0]!, itemId: '2', quantity: 41 }]],
    ['a number of cards no order could hold', [{ ...oneCard.items[0]!, quantity: 10_000_000 }]],
  ])('is refused, with nothing kept, for more than 100 eSIMs: %s', async (_, items) => {
    const app = await start();
    const answer = await app.placeOrder({ ...oneCard, orderId: 'W-BIG', items }).expect(400);

    expect(answer.body.message).toContain('100 eSIMs');
    expect([await db.order.count(), await db.esimUnit.count(), await db.financeEntry.count()]).toEqual([0, 0, 0]);
  });

  it('answers 503, to be sent again, when the database has no connection free in time', async () => {
    const app = await start();
    const busy = new Prisma.PrismaClientKnownRequestError('Transaction API error: Unable to start a transaction in the given time.', { code: 'P2028', clientVersion: 'test' });
    vi.spyOn(app.app.get(OrderIntake), 'receive').mockRejectedValueOnce(busy);

    const answer = await app.placeOrder(oneCard).expect(503);
    expect(answer.headers['retry-after']).toBe('1');
    expect(await db.order.count()).toBe(0);
    await app.placeOrder(oneCard).expect(200); // sent again
    expect(await db.esimUnit.count()).toBe(1);
  });

  it('answers each of 500 copies of an order sent at once with the order or 503, and keeps it once', async () => {
    const app = await start();
    await app.app.listen(0, '127.0.0.1');
    const { port } = (app.app.getHttpServer() as Server).address() as AddressInfo;
    // 200 connections at a time: more than this machine queues are refused before they reach the system.
    const agent = new http.Agent({ keepAlive: true, maxSockets: 200 });
    onTestFinished(() => agent.destroy());
    const send = () =>
      new Promise<{ status: number; body: { orderPage?: string } }>((resolve, reject) => {
        const body = JSON.stringify(oneCard);
        const sent = http.request(
          { agent, port, host: '127.0.0.1', path: '/website/orders', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-api-key': testWebsiteKey } },
          (answer) => {
            let text = '';
            answer.on('data', (chunk: Buffer) => (text += chunk));
            answer.on('end', () => resolve({ status: answer.statusCode!, body: JSON.parse(text) }));
          },
        );
        sent.on('error', reject);
        sent.end(body);
      });
    const answers = await Promise.all(Array.from({ length: 500 }, send));

    const statuses = [...new Set(answers.map((a) => a.status))].sort();
    expect(statuses.every((status) => status === 200 || status === 503), `statuses ${statuses.join(', ')}`).toBe(true);
    expect(new Set(answers.filter((a) => a.status === 200).map((a) => a.body.orderPage)).size).toBe(1);
    expect([await db.order.count(), await db.esimUnit.count(), await db.providerOrder.count()]).toEqual([1, 1, 1]);
    expect((await db.financeEntry.findMany()).map((e) => e.label).sort()).toEqual(['Buyer paid', 'Gateway fee']);
  }, 60_000);

  it('takes an order of 100 eSIMs, the most an order may have', async () => {
    const app = await start();
    await app.placeOrder({ ...oneCard, orderId: 'W-100', totalPaidMyr: '1488.00', items: [{ ...oneCard.items[0]!, quantity: 100 }] }).expect(200);

    expect([await db.esimUnit.count(), await db.providerOrder.count()]).toEqual([100, 100]);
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

  it('keeps no buyer details from an order refused for its different content', async () => {
    const app = await start();
    await app.placeOrder(oneCard).expect(200);
    const guest = { id: 'guest', region: 'Selangor' };

    await app.placeOrder({ ...oneCard, totalPaidMyr: '99.00', buyer: guest }).expect(409);

    expect([await db.orderBuyerPii.count(), (await db.order.findFirstOrThrow()).buyerRegion]).toEqual([0, null]);
    await app.placeOrder({ ...oneCard, buyer: guest }).expect(200); // the same order, now with its buyer
    expect([await db.orderBuyerPii.count(), (await db.order.findFirstOrThrow()).buyerRegion]).toEqual([1, 'Selangor']);
    await app.purchases();
    expect(provider.calls).toHaveLength(1); // one card, bought once
    await app.notify(provider.issuedWebhook(provider.calls[0]!.idempotencyKey));
    // Paid RM 14.88 once, less a 3% fee (0.4464); USD 2.48 x 4.00 for the card
    const ledger = await db.financeEntry.findMany({ orderBy: { amountMyr: 'desc' } });
    expect(ledger.map((e) => [e.label, e.amount.toFixed(2), e.amountMyr.toFixed(2)])).toEqual([
      ['Buyer paid', '14.88', '14.88'],
      ['Gateway fee', '-0.45', '-0.45'],
      ['eSIM cost', '-2.48', '-9.92'],
    ]);
  });

  it('is refused when sent again for another buyer, and keeps the first one', async () => {
    const app = await start();
    const first = await app.placeOrder({ ...oneCard, buyer: { id: 'buyer-a', region: 'Selangor' } }).expect(200);

    const other = await app.placeOrder({ ...oneCard, buyer: { id: 'buyer-b', region: 'Penang' } }).expect(409);

    expect(other.body.orderPage).toBeUndefined();
    const kept = await db.orderBuyerPii.findFirstOrThrow();
    expect(kept.buyerIdHash).toBe(app.app.get(Secrets).hashBuyerId('WEBSITE', 'buyer-a'));
    expect((await db.order.findFirstOrThrow()).buyerRegion).toBe('Selangor');
    // The first buyer's order, sent again, is still the same one, and so is an order sent without its buyer.
    expect((await app.placeOrder({ ...oneCard, buyer: { id: 'buyer-a', region: 'Selangor' } }).expect(200)).body).toEqual(first.body);
    expect((await app.placeOrder(oneCard).expect(200)).body).toEqual(first.body);
    await app.purchases();
    expect(provider.calls).toHaveLength(1); // one card, bought once
    await app.notify(provider.issuedWebhook(provider.calls[0]!.idempotencyKey));
    // Paid RM 14.88 once, less a 3% fee (0.4464); USD 2.48 x 4.00 for the card
    const ledger = await db.financeEntry.findMany({ orderBy: { amountMyr: 'desc' } });
    expect(ledger.map((e) => [e.label, e.amount.toFixed(2), e.amountMyr.toFixed(2)])).toEqual([
      ['Buyer paid', '14.88', '14.88'],
      ['Gateway fee', '-0.45', '-0.45'],
      ['eSIM cost', '-2.48', '-9.92'],
    ]);
  });

  it('takes the first buyer it is sent with, and any buyer once their details are due to be deleted', async () => {
    const app = await start();
    await app.placeOrder(oneCard).expect(200);
    await app.placeOrder({ ...oneCard, buyer: { id: 'buyer-b' } }).expect(200);
    await app.placeOrder({ ...oneCard, buyer: { id: 'buyer-c' } }).expect(409);

    app.clock.advance(90 * 24 * 60 * 60_000);
    await app.placeOrder({ ...oneCard, buyer: { id: 'buyer-c' } }).expect(200);
    expect((await db.orderBuyerPii.findFirstOrThrow()).buyerIdHash).toBe(app.app.get(Secrets).hashBuyerId('WEBSITE', 'buyer-b'));
    await app.purchases();
    expect(provider.calls).toHaveLength(1);
    await app.notify(provider.issuedWebhook(provider.calls[0]!.idempotencyKey));
    const ledger = await db.financeEntry.findMany({ orderBy: { amountMyr: 'desc' } });
    expect(ledger.map((e) => [e.label, e.amountMyr.toFixed(2)])).toEqual([
      ['Buyer paid', '14.88'],
      ['Gateway fee', '-0.45'],
      ['eSIM cost', '-9.92'],
    ]);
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
    expect(await db.financeEntry.count({ where: { source: 'PROVIDER_COST' } })).toBe(1);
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
    const [cost] = await db.financeEntry.findMany({ where: { source: 'PROVIDER_COST' } });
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
      { id: expect.any(String), card: 'Card 1 of 1', plan: 'China 1GB/Day · 3 Days', status: 'preparing' },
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
    data: {
      eventType: 5,
      businessType: 'ESIM',
      data: [{ orderNo: 'PV1', iccid: '8997250230000000001', orderStatus: 'INUSE', statusChangeTime: '2026-01-15T04:00:04Z' }],
    },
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
