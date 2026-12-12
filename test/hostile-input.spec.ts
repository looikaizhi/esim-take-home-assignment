import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { logIn } from './support/admin.js';
import { seedChina } from './support/catalogue.js';
import { useTestDatabase } from './support/database.js';
import { FakeProvider } from './support/fake-provider.js';
import { cardsOf, oneCard, startFlow } from './support/flow.js';
import { assertInvariants } from './support/invariants.js';

// What no caller should send: each is refused with 4xx, nothing is kept, and the system goes on.
const db = useTestDatabase();
let provider: FakeProvider;

beforeEach(async () => {
  provider = new FakeProvider();
  await seedChina(db);
});
afterEach(() => assertInvariants(db, provider));

async function start() {
  const app = await startFlow(provider);
  const { orderPage } = (await app.placeOrder(oneCard).expect(200)).body as { orderPage: string };
  return { ...app, orderPage, admin: await logIn(app.app) };
}

describe('a request no caller should send', () => {
  it.each([
    ['an order id', { orderId: 'W\u00001' }],
    ['a SKU', { items: [{ ...oneCard.items[0]!, sku: 'WEB-CN\u0000' }] }],
    ['a region of the buyer', { buyer: { id: 'guest', region: 'Sel\u0000angor' } }],
  ])('with a NUL character in %s is refused with 400', async (_, change) => {
    const app = await start();
    const answer = await app.placeOrder({ ...oneCard, orderId: 'W-NUL', ...change }).expect(400);
    expect(answer.body.message).toBe('A NUL character is not allowed');
    expect(await db.order.count()).toBe(1); // only the one from before
  });

  it('with a NUL character in an address or a refund request is refused with 400, on every door', async () => {
    const app = await start();
    const card = (await cardsOf(db))[0]!;
    const api = request(app.app.getHttpServer());

    await api.get('/orders/%00').set('accept', 'application/json').expect(400);
    await app.askRefund(app.orderPage, { requestId: 'R\u0000', cards: [card.id] }).expect(400);
    await app.withdrawRefund(app.orderPage, '%00').expect(400);
    await app.admin.get('orders/%00').expect(400);
    await app.admin.get('refunds/%00').expect(400);
    expect(await db.refundCase.count()).toBe(0);
  });

  it('with an amount larger than any can be is refused with 400', async () => {
    const app = await start();
    const answer = await app.placeOrder({ ...oneCard, orderId: 'W-HUGE', totalPaidMyr: '10000000000.00' }).expect(400);
    expect(JSON.stringify(answer.body)).toContain('more than an amount of money can be here');

    const variation = await db.listingVariation.findFirstOrThrow({ where: { listing: { shop: { code: 'WEB' } } } });
    await app.admin.post(`variations/${variation.id}/price`).send({ priceMyr: '10000000000.00' }).expect(409);
    expect((await db.listingVariation.findUniqueOrThrow({ where: { id: variation.id } })).priceOverrideMyr).toBeNull();
  });

  it('as a provider webhook nested deeper than a call stack goes is refused as unsigned, and the system goes on', async () => {
    const app = await start();
    const deep = `{"sign":"x","data":${'['.repeat(45_000)}${']'.repeat(45_000)}}`;

    await app.sendWebhook(deep).expect(401);
    expect(await db.inboundEvent.count()).toBe(0);
    await request(app.app.getHttpServer()).get('/health').expect(200);
  });

  it('for a report of days no business has is refused with 400, and an attempt that is not there with 404', async () => {
    const app = await start();

    const report = await app.admin.get('report').query({ from: '0001-01-01', to: '9999-12-31' }).expect(400);
    expect(report.body.message).toBe('0001-01-01 is not a day from 2000 to 2099');
    await app.admin.post('attempts/nope/not-bought').expect(404);
  });
});
