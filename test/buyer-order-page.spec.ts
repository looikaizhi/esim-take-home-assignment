import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { OrderPage } from '../src/channels/website/order-page-api.js';
import { seedChina } from './support/catalogue.js';
import { useTestDatabase } from './support/database.js';
import { FakeProvider } from './support/fake-provider.js';
import { cardsOf, startFlow, twoCards } from './support/flow.js';
import { assertInvariants } from './support/invariants.js';

const db = useTestDatabase();
let provider: FakeProvider;

beforeEach(async () => {
  provider = new FakeProvider();
  await seedChina(db);
});
afterEach(() => assertInvariants(db, provider));

async function delivered() {
  const app = await startFlow(provider);
  const { orderPage } = (await app.placeOrder(twoCards).expect(200)).body as { orderPage: string };
  await app.purchases();
  for (const key of provider.sales.keys()) await app.notify(provider.issuedWebhook(key));
  await app.deliveries();
  return { app, orderPage };
}

describe("the buyer's order page", () => {
  it('is a page for a browser, the same for every address, that holds nothing of the order', async () => {
    const { app, orderPage } = await delivered();
    const [card] = await cardsOf(db);

    const page = await app.orderPage(orderPage).set('accept', 'text/html,application/xhtml+xml,*/*;q=0.8').expect(200);
    const wrong = await app.orderPage('/orders/wrong-token').set('accept', 'text/html').expect(200);
    // A link preview, or anything else that does not ask for JSON.
    for (const accept of ['*/*', '']) {
      expect((await app.orderPage(orderPage).set('accept', accept).expect(200)).text).toBe(page.text);
    }

    expect(page.headers['content-type']).toMatch(/^text\/html/);
    expect(wrong.text).toBe(page.text);
    for (const secret of [card!.lpa!, card!.iccid!, card!.id, 'W1003']) expect(page.text).not.toContain(secret);
  });

  it('gives the order to the page, and neither is kept by a cache or passed on to another site', async () => {
    const { app, orderPage } = await delivered();

    for (const accept of ['text/html', 'application/json']) {
      const response = await app.orderPage(orderPage).set('accept', accept).expect(200);
      expect(response.headers).toMatchObject({
        vary: 'Accept',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'x-robots-tag': 'noindex',
      });
    }
    const order: OrderPage = (await app.orderPage(orderPage).set('accept', 'application/json').expect(200)).body;
    expect(order.cards.map((c) => [c.card, c.status])).toEqual([['Card 1 of 2', 'ready'], ['Card 2 of 2', 'ready']]);
    await app.orderPage('/orders/wrong-token').set('accept', 'application/json').expect(404);
  });

  it('lets the buyer take back only their own requests, while they are not decided', async () => {
    const { app, orderPage } = await delivered();
    const [first, second] = await cardsOf(db);
    const order = await db.order.findFirstOrThrow();
    await app.askRefund(orderPage, { requestId: 'R1', cards: [first!.id] }).expect(200);
    app.clock.advance(1000);
    const ours = await app.refunds.openByAdmin(order.id, { requestId: 'A1', cards: [second!.id] });
    const open = async () => ((await app.orderPage(orderPage).expect(200)).body as OrderPage).refunds.map((r) => r.canWithdraw);
    expect(await open()).toEqual([true, false]);
    await app.refunds.reject(ours.id);
    app.clock.advance(1000);
    await app.askRefund(orderPage, { requestId: 'R2', cards: [second!.id] }).expect(200);
    await app.refunds.approve((await db.refundCase.findFirstOrThrow({ where: { externalRefundId: 'buyer:R2' } })).id);

    const { refunds }: OrderPage = (await app.orderPage(orderPage).expect(200)).body;

    expect(refunds.map((r) => [r.status, r.canWithdraw])).toEqual([
      ['requested', true],
      ['rejected', false],
      ['approved', false],
    ]);
  });
});
