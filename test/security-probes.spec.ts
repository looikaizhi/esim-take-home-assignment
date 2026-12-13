import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import type { OrderList } from '../src/admin/api.js';
import { logIn } from './support/admin.js';
import { testAdminPassword, testWebsiteKey } from './support/app.js';
import { seedChina } from './support/catalogue.js';
import { useTestDatabase } from './support/database.js';
import { FakeProvider } from './support/fake-provider.js';
import { cardsOf, oneCard, startFlow, twoCards } from './support/flow.js';
import { assertInvariants } from './support/invariants.js';

// Security probes for the A01–A18 checklist: what an attacker can send at each door.
const db = useTestDatabase();
let provider: FakeProvider;

beforeEach(async () => {
  provider = new FakeProvider();
  await seedChina(db);
});
afterEach(() => assertInvariants(db, provider));

type Flow = Awaited<ReturnType<typeof startFlow>>;

async function delivered(app: Flow, body: object) {
  const { orderPage } = (await app.placeOrder(body).expect(200)).body as { orderPage: string };
  await app.purchases();
  for (const key of provider.sales.keys()) await app.notify(provider.issuedWebhook(key));
  await app.deliveries();
  const ids = (await cardsOf(db)).map((c) => c.id);
  return { orderPage, ids };
}
const buyerRefunds = async () => (await db.financeEntry.findMany({ where: { label: 'Buyer Refund' } })).map((e) => e.amountMyr.toFixed(2));

describe('A02 fake payment: only our website server may say an order is paid', () => {
  it.each([[undefined], ['wrong-key'], [testWebsiteKey + 'x']])('refuses key %j with 401 and keeps nothing', async (key) => {
    const app = await startFlow(provider);
    const api = request(app.app.getHttpServer()).post('/website/orders');
    await (key === undefined ? api : api.set('x-api-key', key)).send(oneCard).expect(401);
    expect([await db.order.count(), await db.esimUnit.count()]).toEqual([0, 0]);
  });
});

describe('A03 quantity tampering', () => {
  it.each([0, -1, 1.5, '2', 101, 1e9, null])('refuses quantity %j with 400 and keeps nothing', async (quantity) => {
    const app = await startFlow(provider);
    await app.placeOrder({ ...oneCard, orderId: 'W-Q', items: [{ ...oneCard.items[0]!, quantity }] }).expect(400);
    expect([await db.order.count(), await db.esimUnit.count()]).toEqual([0, 0]);
  });

  it('refuses 2 lines of 60 (120 cards in all) with 400', async () => {
    const app = await startFlow(provider);
    const line = { ...oneCard.items[0]!, quantity: 60 };
    await app.placeOrder({ ...oneCard, orderId: 'W-Q2', items: [line, { ...line, itemId: '2' }] }).expect(400);
    expect(await db.esimUnit.count()).toBe(0);
  });

  it('refuses a negative price or total with 400', async () => {
    const app = await startFlow(provider);
    await app.placeOrder({ ...oneCard, orderId: 'W-N1', totalPaidMyr: '-14.88' }).expect(400);
    await app.placeOrder({ ...oneCard, orderId: 'W-N2', items: [{ ...oneCard.items[0]!, unitPriceMyr: '-1.00' }] }).expect(400);
    expect(await db.order.count()).toBe(0);
  });
});

describe("A06 IDOR: one buyer's order token reaches nothing of another's", () => {
  it("cannot ask a refund for another order's card, nor withdraw another order's refund", async () => {
    const app = await startFlow(provider);
    const a = await delivered(app, oneCard);
    const { orderPage: pageB } = (await app.placeOrder(twoCards).expect(200)).body as { orderPage: string };
    const cardsB = (await cardsOf(db)).filter((c) => !a.ids.includes(c.id)).map((c) => c.id);
    const cardA = a.ids[0]!;

    // Buyer B asks to refund buyer A's card with B's own token.
    await app.askRefund(pageB, { requestId: 'X1', cards: [cardA] }).expect(400);
    // Buyer A's own refund, which B then tries to withdraw.
    const refundA = (await app.askRefund(a.orderPage, { requestId: 'R1', cards: [cardA] }).expect(200)).body.id as string;
    await app.withdrawRefund(pageB, refundA).expect(404);
    expect((await db.refundCase.findUniqueOrThrow({ where: { id: refundA } })).status).toBe('REQUESTED');
    // A's page through B's token shows only B's cards.
    const shownB = (await app.orderPage(pageB).expect(200)).body.cards as { id: string }[];
    expect(shownB.map((c) => c.id).sort()).toEqual([...cardsB].sort());
  });

  it('gives order pages a token of 256 bits of randomness, and 404 for its neighbours', async () => {
    const app = await startFlow(provider);
    const { orderPage } = (await app.placeOrder(oneCard).expect(200)).body as { orderPage: string };
    const token = orderPage.split('/').pop()!;
    expect(token).toMatch(/^[\w-]{43}$/); // 43 base64url characters
    await app.orderPage(`/orders/${token.toUpperCase()}`).expect(404);
    await app.orderPage(`/orders/${oneCard.orderId}`).expect(404);
  });
});

describe('A07 refund approval race', () => {
  it('approved by 5 admin requests at once: one 204, the rest 409, one Buyer Refund, card stopped once', async () => {
    const app = await startFlow(provider);
    const admin = await logIn(app.app);
    const { orderPage, ids } = await delivered(app, oneCard);
    const refundId = (await app.askRefund(orderPage, { requestId: 'R1', cards: ids }).expect(200)).body.id as string;
    const usage = (await admin.get(`refunds/${refundId}/usage`).expect(200)).body as { cardId: string; usage: string }[];
    const seen = Object.fromEntries(usage.map((c) => [c.cardId, c.usage]));

    const answers = await Promise.all(Array.from({ length: 5 }, () => admin.post(`refunds/${refundId}/approve`, { seen, amounts: {} })));

    expect(answers.map((a) => a.status).sort()).toEqual([204, 409, 409, 409, 409]);
    expect(await buyerRefunds()).toEqual(['-14.88']);
    expect((await cardsOf(db)).map((c) => c.status)).toEqual(['REFUNDED']);
  });

  it('approved, rejected and withdrawn at the same moment: exactly one decision wins', async () => {
    const app = await startFlow(provider);
    const admin = await logIn(app.app);
    const { orderPage, ids } = await delivered(app, oneCard);
    const refundId = (await app.askRefund(orderPage, { requestId: 'R1', cards: ids }).expect(200)).body.id as string;
    const usage = (await admin.get(`refunds/${refundId}/usage`).expect(200)).body as { cardId: string; usage: string }[];
    const seen = Object.fromEntries(usage.map((c) => [c.cardId, c.usage]));

    const answers = await Promise.all([
      admin.post(`refunds/${refundId}/approve`, { seen, amounts: {} }),
      admin.post(`refunds/${refundId}/reject`),
      app.withdrawRefund(orderPage, refundId),
    ]);

    expect(answers.filter((a) => a.status < 300)).toHaveLength(1);
    expect(answers.filter((a) => a.status === 409)).toHaveLength(2);
    const { status } = await db.refundCase.findUniqueOrThrow({ where: { id: refundId } });
    expect(await buyerRefunds()).toEqual(status === 'APPROVED' ? ['-14.88'] : []);
  });
});

describe('A08 duplicate refund', () => {
  it('the same request sent 10 times at once opens one refund', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await delivered(app, oneCard);
    const answers = await Promise.all(Array.from({ length: 10 }, () => app.askRefund(orderPage, { requestId: 'R1', cards: ids })));
    expect([...new Set(answers.map((a) => a.status))]).toEqual([200]);
    expect(new Set(answers.map((a) => a.body.id)).size).toBe(1);
    expect(await db.refundCase.count()).toBe(1);
  });

  it('10 different requests for the same card at once: one opens, the rest 409', async () => {
    const app = await startFlow(provider);
    const { orderPage, ids } = await delivered(app, oneCard);
    const answers = await Promise.all(Array.from({ length: 10 }, (_, i) => app.askRefund(orderPage, { requestId: `R${i}`, cards: ids })));
    expect(answers.map((a) => a.status).sort()).toEqual([200, ...Array(9).fill(409)]);
    expect(await db.refundCase.count()).toBe(1);
  });
});

describe('A12 webhook replay', () => {
  it('stores a signed provider event once, however its body is spaced, reordered or padded with empty fields', async () => {
    const app = await startFlow(provider);
    await app.placeOrder(oneCard).expect(200);
    await app.purchases();
    const raw = provider.issuedWebhook((await cardsOf(db))[0]!.attempts[0]!.idempotencyKey);
    const body = JSON.parse(raw) as Record<string, unknown>;
    // None of these changes what the signature covers, so each is still signed.
    const variants = [
      raw,
      JSON.stringify(body, null, 2),
      JSON.stringify(Object.fromEntries(Object.entries(body).reverse())),
      JSON.stringify({ ...body, padding: null }),
      JSON.stringify({ ...body, padding: {}, more: [], text: '' }),
    ];

    for (const variant of variants) await app.sendWebhook(variant).expect(200);

    expect(await db.inboundEvent.count({ where: { source: 'PROVIDER' } })).toBe(1);
    await app.events();
    await app.deliveries();
    expect((await cardsOf(db)).map((c) => c.status)).toEqual(['DELIVERED']);
  });
});

const INJECTIONS = [
  "' OR '1'='1",
  "'; DROP TABLE \"Order\"; --",
  '1 UNION SELECT "pageToken" FROM "Order"--',
  '%',
  '_',
  '\\',
];

describe('A15 SQL injection', () => {
  it.each(INJECTIONS)('%j in an order page token, a refund id or an admin id finds nothing', async (text) => {
    const app = await startFlow(provider);
    const admin = await logIn(app.app);
    const { orderPage } = (await app.placeOrder(oneCard).expect(200)).body as { orderPage: string };
    const path = encodeURIComponent(text);

    await app.orderPage(`/orders/${path}`).expect(404);
    await app.withdrawRefund(orderPage, path).expect(404);
    expect([404, 400]).toContain((await admin.get(`orders/${path}`)).status);
    expect([404, 400]).toContain((await admin.get(`refunds/${path}`)).status);
    expect([await db.order.count(), await db.esimUnit.count()]).toEqual([1, 1]);
  });

  it.each(INJECTIONS)('%j as an admin search matches only orders whose number holds it literally', async (text) => {
    const app = await startFlow(provider);
    const admin = await logIn(app.app);
    await app.placeOrder(oneCard).expect(200);
    const { total } = (await admin.get('orders').query({ search: text }).expect(200)).body as { total: number };
    expect(total).toBe(0);
  });

  it('finds an order whose number holds %, _ or \\ by that character, and only it', async () => {
    const app = await startFlow(provider);
    const admin = await logIn(app.app);
    for (const orderId of ['W-50%', 'W_7', 'W\\9', 'W1002']) await app.placeOrder({ ...oneCard, orderId }).expect(200);
    const found = async (search: string) =>
      ((await admin.get('orders').query({ search }).expect(200)).body as OrderList).orders.map((o) => o.externalOrderId);

    expect(await found('%')).toEqual(['W-50%']);
    expect(await found('_')).toEqual(['W_7']);
    expect(await found('\\')).toEqual(['W\\9']);
    expect((await found('w')).sort()).toEqual(['W-50%', 'W1002', 'W\\9', 'W_7']);
  });

  it('stores an order number made of SQL as plain text, and every table is still there', async () => {
    const app = await startFlow(provider);
    const admin = await logIn(app.app);
    const orderId = `x'); DELETE FROM "Order"; --`;
    await app.placeOrder({ ...oneCard, orderId }).expect(200);
    const { orders } = (await admin.get('orders').query({ search: 'DELETE' }).expect(200)).body as OrderList;
    expect(orders).toHaveLength(1);
    expect(await db.order.findFirstOrThrow()).toMatchObject({ externalOrderId: orderId });
  });

  it('refuses an admin search sent as an array with 400, and never passes a query object on to the database', async () => {
    const app = await startFlow(provider);
    const admin = await logIn(app.app);
    await app.placeOrder(oneCard).expect(200);
    await admin.get('orders?search=a&search=b').expect(400);
    await admin.get('orders?page=1%20OR%201=1').expect(400);
    // Express 5 parses queries flat: `search[contains]` is a key of its own, which is ignored.
    const ignored = await admin.get('orders?search[contains]=nothing-matches-this').expect(200);
    expect(ignored.body.total).toBe(1);
  });
});

const XSS = '<img src=x onerror=alert(1)>';

describe('A16 stored XSS', () => {
  it('serves what a buyer or website sent only as JSON, never inside HTML', async () => {
    const app = await startFlow(provider);
    const admin = await logIn(app.app);
    const { orderPage } = (
      await app
        .placeOrder({ ...oneCard, orderId: XSS, buyer: { id: '<script>alert(1)</script>', name: XSS, email: XSS, region: XSS } })
        .expect(200)
    ).body as { orderPage: string };
    const cardId = (await cardsOf(db))[0]!.id;
    await app.askRefund(orderPage, { requestId: XSS, cards: [cardId], reason: XSS }).expect((r) => expect(r.status).toBeLessThan(500));

    const list = await admin.get('orders').expect(200);
    expect(list.headers['content-type']).toMatch(/^application\/json/);
    const order = await db.order.findFirstOrThrow();
    const detail = await admin.get(`orders/${order.id}`).expect(200);
    expect(detail.headers['content-type']).toMatch(/^application\/json/);
    const refunds = await admin.get('refunds').expect(200);
    expect(refunds.headers['content-type']).toMatch(/^application\/json/);

    // The buyer's page, asked for as HTML, is the same static page for every order.
    const html = await request(app.app.getHttpServer()).get(orderPage).set('accept', 'text/html').expect(200);
    expect(html.text).not.toContain('onerror');
    expect(html.text).not.toContain('<script>alert');
    const json = await app.orderPage(orderPage).expect(200);
    expect(json.headers['content-type']).toMatch(/^application\/json/);
  });

  it('escapes what comes back from Shopee or Lazada on the page it answers with', async () => {
    const app = await startFlow(provider);
    for (const platform of ['shopee', 'lazada']) {
      const answer = await request(app.app.getHttpServer())
        .get(`/admin/${platform}/authorized`)
        .query({ code: XSS, shop_id: XSS, state: `<script>alert(1)</script>` });
      expect(answer.status).toBe(400);
      expect(answer.text).not.toContain('<script>alert');
      expect(answer.text).not.toContain('<img src=x');
    }
  });

  it('answers an unknown page token, asked for as HTML, without echoing it', async () => {
    const app = await startFlow(provider);
    const answer = await request(app.app.getHttpServer()).get(`/orders/${encodeURIComponent(XSS)}`).set('accept', 'text/html');
    expect(answer.text).not.toContain('<img src=x');
  });
});

describe('A17 session and CSRF', () => {
  it('needs the session cookie for every admin action', async () => {
    const app = await startFlow(provider);
    const api = request(app.app.getHttpServer());
    for (const path of ['refunds/x/approve', 'refunds/x/reject', 'cards/x/resend', 'variations/x/price', 'listings/x/publish', 'shops/x/poll', 'api/shops/x/authorize']) {
      const url = path.startsWith('api/') ? `/admin/${path}` : `/admin/api/${path}`;
      expect((await api.post(url).send({})).status, url).toBe(401);
    }
  });

  it('sets a cookie that other sites cannot send, and lets no other origin read an answer', async () => {
    const app = await startFlow(provider);
    const api = request(app.app.getHttpServer());
    const login = await api.post('/admin/api/session').send({ password: testAdminPassword }).expect(204);
    const cookie = (login.headers['set-cookie'] as unknown as string[])[0]!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Path=\/admin/);

    const preflight = await api
      .options('/admin/api/refunds/x/approve')
      .set('origin', 'https://evil.example')
      .set('access-control-request-method', 'POST');
    expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
    const read = await api.get('/admin/api/orders').set('cookie', cookie).set('origin', 'https://evil.example').expect(200);
    expect(read.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('refuses a forged or replayed OAuth state, so no other site can connect a shop', async () => {
    const app = await startFlow(provider);
    const shop = await db.shop.findFirstOrThrow({ where: { channel: 'SHOPEE' } });
    const answer = await request(app.app.getHttpServer())
      .get('/admin/shopee/authorized')
      .query({ code: 'c', shop_id: '1', state: `${shop.id}.${Date.now() + 60_000}.forged` });
    expect(answer.status).toBe(400);
    expect(await db.shopCredential.count()).toBe(0);
  });
});

describe('response headers', () => {
  it('let no other site frame a page, nor a browser guess a type, and do not name the framework', async () => {
    const app = await startFlow(provider);
    const { orderPage } = (await app.placeOrder(oneCard).expect(200)).body as { orderPage: string };
    const api = request(app.app.getHttpServer());

    const answers = {
      'order page': await api.get(orderPage).set('accept', 'text/html'),
      'order page JSON': await app.orderPage(orderPage),
      'admin API, logged out': await api.get('/admin/api/session'),
      health: await api.get('/health'),
      'no such address': await api.get('/nowhere'),
    };
    for (const [what, answer] of Object.entries(answers)) {
      expect(answer.headers['x-frame-options'], what).toBe('DENY');
      expect(answer.headers['content-security-policy'], what).toBe("frame-ancestors 'none'");
      expect(answer.headers['x-content-type-options'], what).toBe('nosniff');
      expect(answer.headers['x-powered-by'], what).toBeUndefined();
      expect(answer.headers['strict-transport-security'], what).toBeUndefined(); // not over HTTPS
    }
  });

  it('tell a browser to come back only over HTTPS once it came over HTTPS', async () => {
    const app = await startFlow(provider);
    const answer = await request(app.app.getHttpServer()).get('/health').set('x-forwarded-proto', 'https').expect(200);
    expect(answer.headers['strict-transport-security']).toBe('max-age=31536000');
  });
});

describe('A18 resource exhaustion', () => {
  it('refuses a body over 100 KB with 413, on every door, and goes on', async () => {
    const app = await startFlow(provider);
    const api = request(app.app.getHttpServer());
    const big = JSON.stringify({ ...oneCard, pad: 'x'.repeat(200_000) });
    expect((await api.post('/website/orders').set('x-api-key', testWebsiteKey).set('content-type', 'application/json').send(big)).status).toBe(413);
    expect((await api.post('/webhooks/provider').set('content-type', 'application/json').send(big)).status).toBe(413);
    await api.get('/health').expect(200);
    expect(await db.order.count()).toBe(0);
  });

  it('answers 200 distinct orders sent at once with 200 or 503, never 500, and keeps each once', async () => {
    const app = await startFlow(provider);
    await app.app.listen(0, '127.0.0.1');
    const { port } = (app.app.getHttpServer() as Server).address() as AddressInfo;
    const agent = new http.Agent({ keepAlive: true, maxSockets: 200 });
    onTestFinished(() => agent.destroy());
    const send = (i: number) =>
      new Promise<number>((resolve, reject) => {
        const body = JSON.stringify({ ...oneCard, orderId: `W-BURST-${i}` });
        const sent = http.request(
          { agent, port, host: '127.0.0.1', path: '/website/orders', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-api-key': testWebsiteKey } },
          (answer) => {
            answer.resume();
            answer.on('end', () => resolve(answer.statusCode!));
          },
        );
        sent.on('error', reject);
        sent.end(body);
      });
    const statuses = await Promise.all(Array.from({ length: 200 }, (_, i) => send(i)));
    const counts = statuses.reduce<Record<number, number>>((all, s) => ({ ...all, [s]: (all[s] ?? 0) + 1 }), {});
    expect(Object.keys(counts).every((s) => s === '200' || s === '503'), JSON.stringify(counts)).toBe(true);
    expect(await db.order.count()).toBe(counts[200] ?? 0);
    expect(await db.esimUnit.count()).toBe(counts[200] ?? 0);
  }, 120_000);

  it('takes 10 orders of 100 eSIMs at once without a transaction timing out', async () => {
    const app = await startFlow(provider);
    const answers = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        app.placeOrder({ ...oneCard, orderId: `W-BIG-${i}`, totalPaidMyr: '1488.00', items: [{ ...oneCard.items[0]!, quantity: 100 }] }),
      ),
    );
    const counts = answers.reduce<Record<number, number>>((all, a) => ({ ...all, [a.status]: (all[a.status] ?? 0) + 1 }), {});
    expect(Object.keys(counts).every((s) => s === '200' || s === '503'), JSON.stringify(counts)).toBe(true);
    expect(await db.esimUnit.count()).toBe((counts[200] ?? 0) * 100);
    expect(provider.calls).toEqual([]); // saved before any purchase
  }, 120_000);
});
