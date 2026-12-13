import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { Decimal } from '../src/shared/money.js';
import { AppLogger } from '../src/shared/logger.js';
import { Secrets } from '../src/shared/secrets.js';
import { china, seedChina } from './support/catalogue.js';
import { useTestDatabase } from './support/database.js';
import { FakeProvider } from './support/fake-provider.js';
import { cardsOf, MINUTE, order as websiteOrder } from './support/flow.js';
import { assertInvariants } from './support/invariants.js';
import { logIn } from './support/admin.js';
import { buyer, paid, startMarketplace, unpaid } from './support/marketplace.js';

const db = useTestDatabase();
let provider: FakeProvider;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const start = () => startMarketplace(db, provider);
const orders = () => db.order.findMany({ include: { items: true, buyerPii: true }, orderBy: { externalOrderId: 'asc' } });

beforeEach(async () => {
  provider = new FakeProvider();
  await seedChina(db);
});
afterEach(() => assertInvariants(db, provider));

describe('a marketplace order', () => {
  it('is read afresh on every push, and bought only once it is paid', async () => {
    const app = await start();
    await app.platformHas('SP1', unpaid());

    await app.pushed('SP1', '260115ABC');
    const [waiting] = await orders();
    expect([waiting!.channelStatus, waiting!.paidAt, await db.esimUnit.count()]).toEqual(['UNPAID', null, 0]);

    await app.platformHas('SP1', paid());
    await app.pushed('SP1', '260115ABC');
    await app.purchases();

    const [bought] = await orders();
    expect([bought!.channelStatus, bought!.paidAt?.toISOString()]).toEqual(['READY_TO_SHIP', '2026-01-15T03:59:00.000Z']);
    expect(provider.calls.map((c) => c.productCode)).toEqual([china.dayPass1Gb3Days, china.dayPass1Gb3Days]);
    for (const call of provider.calls) await app.notify(provider.issuedWebhook(call.idempotencyKey));
  });

  it('is found by polling every 10 minutes from 10 minutes before the last poll, even after 3 hours down', async () => {
    const app = await start();
    const t0 = app.clock.now().getTime();
    await app.polls();
    // Changed just before that poll, but the platform listed it late.
    await app.platformHas('SP1', paid({ externalOrderId: 'LATE' }), new Date(t0 - 5 * MINUTE));
    app.clock.advance(5 * MINUTE);
    await app.polls(); // not due yet
    await app.platformHas('SP1', paid({ externalOrderId: 'DURING-DOWNTIME' }), new Date(t0 + HOUR));
    app.clock.advance(3 * HOUR);

    await app.polls();

    expect(app.marketplace('SHOPEE').polls.filter((p) => p.shopCode === 'SP1')).toEqual([
      { shopCode: 'SP1', from: new Date(t0 - 10 * MINUTE), to: new Date(t0) },
      { shopCode: 'SP1', from: new Date(t0 - 10 * MINUTE), to: new Date(t0 + 3 * HOUR + 5 * MINUTE) },
    ]);
    expect((await orders()).map((o) => o.externalOrderId)).toEqual(['DURING-DOWNTIME', 'LATE']);
    expect(await db.shop.findUniqueOrThrow({ where: { code: 'LZ1' } })).toMatchObject({ lastPolledAt: app.clock.now() });
  });

  it('is saved once, and bought once, when a push and a poll bring it at the same moment', async () => {
    const app = await start();
    await app.platformHas('SP1', paid());
    await app.push(await db.shop.findUniqueOrThrow({ where: { code: 'SP1' } }), '260115ABC');

    await Promise.all([app.marketplaceEvents(), app.polls()]);
    await app.purchases();

    expect(await db.order.count()).toBe(1);
    expect(await db.esimUnit.count()).toBe(2);
    expect(provider.calls).toHaveLength(2);
    for (const call of provider.calls) await app.notify(provider.issuedWebhook(call.idempotencyKey));
  });

  it('never buys once cancelled, even when an older "paid" version arrives after', async () => {
    const app = await start();
    await app.platformHas('SP1', unpaid());
    await app.pushed('SP1', '260115ABC');
    await app.platformHas('SP1', unpaid({ status: 'CANCELLED', channelStatus: 'CANCELLED' }));
    await app.pushed('SP1', '260115ABC');

    await app.platformHas('SP1', paid()); // the stale message
    await app.pushed('SP1', '260115ABC');
    await app.purchases();

    const [cancelled] = await orders();
    expect([cancelled!.channelStatus, cancelled!.cancelledAt]).toEqual(['CANCELLED', app.clock.now()]);
    expect([await db.esimUnit.count(), provider.calls.length]).toEqual([0, 0]);
  });

  it('stops buying its cards when it is cancelled after payment, but looks up a purchase already sent', async () => {
    const app = await start();
    await app.platformHas('SP1', paid());
    await app.pushed('SP1', '260115ABC');
    provider.script.push(async (input) => {
      provider.sell(input); // bought, but the answer is lost
      return { kind: 'unknown', reason: 'timed out' };
    });
    const [sent] = await cardsOf(db);
    // Only the first card's purchase goes out before the cancellation.
    await db.providerOrder.updateMany({ where: { esimUnitId: { not: sent!.id } }, data: { nextRunAt: new Date(app.clock.now().getTime() + MINUTE) } });
    await app.purchases();
    await app.platformHas('SP1', paid({ status: 'CANCELLED', channelStatus: 'CANCELLED' }));
    await app.pushed('SP1', '260115ABC');

    app.clock.advance(2 * MINUTE);
    await app.purchases();
    await app.deliveries();

    // Sending it again, even with the same key, could buy what the first call never reached.
    expect([provider.calls.length, provider.lookups.length]).toEqual([1, 1]);
    // Its cost is recorded, but a cancelled order is not delivered.
    expect((await cardsOf(db)).map((c) => c.status)).toEqual(['REFUNDED', 'CANCELLED']);
    expect(app.marketplace('SHOPEE').messages).toEqual([]);
    expect(await db.financeEntry.count()).toBe(1);
  });

  it('buys the right product for each variation, and an unknown SKU only once an admin picks its product', async () => {
    const app = await start();
    await app.platformHas('SP1', paid({
      items: [
        { externalItemId: '1', sku: 'SP1-CN-DAY-1GB-03D', quantity: 1, unitPriceMyr: new Decimal('14.88') },
        { externalItemId: '2', sku: 'SP1-CN-DAY-1GB-04D', quantity: 1, unitPriceMyr: new Decimal('17.28') },
        { externalItemId: '3', sku: 'SP1-CN-DAY-9GB-03D', quantity: 1, unitPriceMyr: new Decimal('50.00') },
      ],
    }));
    await app.pushed('SP1', '260115ABC');

    await app.purchases();
    expect(provider.calls.map((c) => c.productCode)).toEqual([china.dayPass1Gb3Days, china.dayPass1Gb4Days]);
    const unknown = (await cardsOf(db))[2]!;
    expect([unknown.orderItem.sellerSku, unknown.status, unknown.attempts]).toEqual(['SP1-CN-DAY-9GB-03D', 'QUEUED', []]);

    await app.admin.pickProduct(unknown.orderItemId, china.unlimited4Days);
    await app.purchases();
    expect(provider.calls.map((c) => c.productCode)).toEqual([china.dayPass1Gb3Days, china.dayPass1Gb4Days, china.unlimited4Days]);
    for (const call of provider.calls) await app.notify(provider.issuedWebhook(call.idempotencyKey));
  });

  it('is flagged for an admin, and nothing bought, when it has more than 100 eSIMs', async () => {
    const app = await start();
    await app.platformHas('SP1', paid({ items: [{ externalItemId: '1', sku: 'SP1-CN-DAY-1GB-03D', quantity: 101, unitPriceMyr: new Decimal('14.88') }] }));
    await app.pushed('SP1', '260115ABC');
    await app.purchases();

    const [order] = await orders();
    expect(order!.reviewNote).toBe('It has 101 eSIMs, more than the 100 an order may have: none is bought');
    expect([await db.esimUnit.count(), provider.calls.length, await db.financeEntry.count()]).toEqual([0, 0, 0]);
  });

  it('is flagged for an admin when its items change after payment, and nothing is bought or refunded', async () => {
    const app = await start();
    await app.platformHas('SP1', paid());
    await app.pushed('SP1', '260115ABC');

    await app.platformHas('SP1', paid({ items: [{ externalItemId: '1', sku: 'SP1-CN-DAY-1GB-03D', quantity: 3, unitPriceMyr: new Decimal('14.88') }] }));
    await app.pushed('SP1', '260115ABC');

    const [flagged] = await orders();
    expect(flagged!.reviewNote).toBe('Changed after payment, to 3 x SP1-CN-DAY-1GB-03D: nothing was bought or refunded for it');
    expect([flagged!.items[0]!.quantity, await db.esimUnit.count()]).toEqual([2, 2]);

    await app.platformHas('SP1', paid({ channelStatus: 'COMPLETED', items: [{ externalItemId: '1', sku: 'SP1-CN-DAY-1GB-03D', quantity: 3, unitPriceMyr: new Decimal('14.88') }] }));
    await app.pushed('SP1', '260115ABC');
    expect((await orders())[0]!.channelStatus).toBe('COMPLETED'); // its status still follows the platform
  });

  it('is not flagged when only the amount the platform reports changes', async () => {
    const app = await start();
    await app.platformHas('SP1', paid());
    await app.pushed('SP1', '260115ABC');

    await app.platformHas('SP1', paid({ buyerPaidMyr: new Decimal('27.76'), channelStatus: 'SHIPPED' }));
    await app.pushed('SP1', '260115ABC');

    expect((await orders())[0]).toMatchObject({ reviewNote: null, channelStatus: 'SHIPPED' });
  });

  it('is found by polling when the first polls of a shop fail: from 10 minutes before the first try', async () => {
    const app = await start();
    await app.platformHas('SP1', paid());
    const shopee = app.marketplace('SHOPEE');
    const list = shopee.listUpdatedOrders.bind(shopee);
    let down = true;
    const asked = vi.spyOn(shopee, 'listUpdatedOrders').mockImplementation(async (...args) => (down ? Promise.reject(new Error('Shopee is down')) : list(...args)));
    const firstTry = app.clock.now().getTime();

    await app.polls();
    app.clock.advance(12 * MINUTE);
    await app.polls();
    down = false;
    app.clock.advance(12 * MINUTE);
    await app.polls();
    await app.purchases();

    const sp1 = await db.shop.findUniqueOrThrow({ where: { code: 'SP1' } });
    const froms = asked.mock.calls.filter(([shop]) => shop.id === sp1.id).map(([, from]) => from.getTime());
    expect(froms).toEqual([firstTry - 10 * MINUTE, firstTry - 10 * MINUTE, firstTry - 10 * MINUTE]);
    expect([await db.order.count(), provider.calls.length]).toEqual([1, 2]);
    for (const call of provider.calls) await app.notify(provider.issuedWebhook(call.idempotencyKey));
    expect((await db.financeEntry.findMany()).map((e) => `${e.label} ${e.amountMyr.toFixed(2)}`)).toEqual(['eSIM cost -9.92', 'eSIM cost -9.92']);
  });

  it('stays ignored when an admin ignores it while it is being tried, and a retry meanwhile starts afresh', async () => {
    const app = await start();
    const admin = await logIn(app.app);
    const shop = await db.shop.findUniqueOrThrow({ where: { code: 'SP1' } });
    const order = paid();
    const failThrice = async (externalOrderId: string) => {
      await app.push(shop, externalOrderId); // the platform does not have it yet
      for (let i = 0; i < 3; i++) {
        app.clock.advance(5 * MINUTE);
        await app.marketplaceEvents();
      }
      return db.inboundEvent.findFirstOrThrow({ where: { processedAt: null } });
    };
    const event = await failThrice(order.externalOrderId);
    expect(event.tries).toBe(3);
    const shopee = app.marketplace('SHOPEE');
    vi.spyOn(shopee, 'isConnected').mockImplementationOnce(async () => {
      await admin.post(`events/${event.id}/ignore`).expect(204);
      return false; // so it would wait 10 minutes
    });
    app.clock.advance(5 * MINUTE);
    await app.marketplaceEvents();
    await app.platformHas('SP1', order);
    app.clock.advance(11 * MINUTE);
    await app.marketplaceEvents();

    expect(await db.inboundEvent.findUniqueOrThrow({ where: { id: event.id } })).toMatchObject({ processedAt: expect.any(Date), nextRunAt: null });
    expect([await db.order.count(), provider.calls.length]).toEqual([0, 0]);

    // Retried by an admin while it waits for its shop, which it had never tried: it runs now, not in 10 minutes.
    const waiting = { ...order, externalOrderId: '260115WAIT' };
    await app.push(shop, waiting.externalOrderId);
    const fresh = await db.inboundEvent.findFirstOrThrow({ where: { processedAt: null } });
    app.clock.advance(MINUTE);
    vi.spyOn(shopee, 'isConnected').mockImplementationOnce(async () => {
      await admin.post(`events/${fresh.id}/retry`).expect(204);
      return false;
    });
    await app.marketplaceEvents();
    await app.platformHas('SP1', waiting);
    await app.marketplaceEvents();
    expect(await db.order.count()).toBe(1);
    for (const call of provider.calls) await app.notify(provider.issuedWebhook(call.idempotencyKey));

    // Retried by an admin while it fails once more: it keeps its fresh start, not 4 tries.
    const again = await failThrice('260115XYZ');
    vi.spyOn(shopee, 'isConnected').mockImplementationOnce(async () => {
      await admin.post(`events/${again.id}/retry`).expect(204);
      return true;
    });
    app.clock.advance(5 * MINUTE);
    await app.marketplaceEvents();
    expect(await db.inboundEvent.findUniqueOrThrow({ where: { id: again.id } })).toMatchObject({ tries: 0, processedAt: null });
  });

  it('keeps polling past an order it cannot read, and tries that one again later', async () => {
    const app = await start();
    await app.platformHas('SP1', paid({ externalOrderId: 'A' }));
    await app.platformHas('SP1', paid({ externalOrderId: 'B' }));
    const chat = app.marketplace('SHOPEE');
    const fetch = chat.fetchOrder.bind(chat);
    vi.spyOn(chat, 'fetchOrder').mockImplementation(async (shop, id) => {
      if (id === 'A') throw new Error('Platform error');
      return fetch(shop, id);
    });

    await app.polls();
    expect((await orders()).map((o) => o.externalOrderId)).toEqual(['B']);
    expect((await db.shop.findUniqueOrThrow({ where: { code: 'SP1' } })).lastPolledAt).toEqual(app.clock.now());

    vi.mocked(chat.fetchOrder).mockImplementation(fetch);
    app.clock.advance(MINUTE);
    await app.marketplaceEvents();
    expect((await orders()).map((o) => o.externalOrderId)).toEqual(['A', 'B']);
  });

  it('keeps an order a poll could not read while its shop needs authorization, and reads it once authorized', async () => {
    const app = await start();
    await app.platformHas('SP1', paid({ externalOrderId: 'A' }));
    const chat = app.marketplace('SHOPEE');
    const fetch = chat.fetchOrder.bind(chat);
    let connected = true;
    vi.spyOn(chat, 'isConnected').mockImplementation(async () => connected);
    // The seller's authorization ends in the middle of the poll: listed, but not read.
    vi.spyOn(chat, 'fetchOrder').mockImplementation(async () => {
      connected = false;
      throw new Error('Shop SP1 needs to be authorized by its seller');
    });

    await app.polls();
    for (let i = 0; i < 30; i++) {
      app.clock.advance(HOUR);
      await app.marketplaceEvents();
    }
    expect(await orders()).toEqual([]);

    connected = true;
    vi.mocked(chat.fetchOrder).mockImplementation(fetch);
    app.clock.advance(HOUR);
    await app.marketplaceEvents();
    expect((await orders()).map((o) => o.externalOrderId)).toEqual(['A']);
    await app.purchases();
    expect(provider.calls).toHaveLength(2);
    for (const call of provider.calls) await app.notify(provider.issuedWebhook(call.idempotencyKey));
  });
});

describe('delivery through the platform chat', () => {
  async function paidAndBought(app: Awaited<ReturnType<typeof start>>) {
    await app.platformHas('SP1', paid());
    await app.pushed('SP1', '260115ABC');
    await app.purchases();
    return provider.calls.map((c) => c.idempotencyKey);
  }

  it('names the plan a card was bought as, when an admin bought another product for it', async () => {
    const app = await start();
    provider.script.push(async () => ({ kind: 'rejected', code: '4013' }));
    await paidAndBought(app);
    const [failed, other] = await cardsOf(db);
    expect([failed!.status, other!.status]).toEqual(['FAILED', 'PURCHASING']);

    await app.admin.retry(failed!.id, china.dayPass1Gb4Days);
    await app.purchases();
    for (const key of provider.sales.keys()) await app.notify(provider.issuedWebhook(key));
    await app.deliveries();

    expect(provider.calls.map((c) => c.productCode)).toEqual([china.dayPass1Gb3Days, china.dayPass1Gb3Days, china.dayPass1Gb4Days]);
    expect(provider.sales.size).toBe(2);
    expect(app.marketplace('SHOPEE').messages.map((m) => m.text.split('\n').slice(0, 2)).sort()).toEqual([
      ['Your eSIM: Card 1 of 2', 'Plan: China 1GB/Day · 4 Days'],
      ['Your eSIM: Card 2 of 2', 'Plan: China 1GB/Day · 3 Days'],
    ]);
    // USD 2.48 x 4.00 for the card bought as ordered, USD 2.88 x 4.00 for the 4-day plan
    const ledger = await db.financeEntry.findMany({ orderBy: { amountMyr: 'desc' } });
    expect(ledger.map((e) => [e.source, e.esimUnitId, e.amount.toFixed(2), e.amountMyr.toFixed(2)])).toEqual([
      ['PROVIDER_COST', other!.id, '-2.48', '-9.92'],
      ['PROVIDER_COST', failed!.id, '-2.88', '-11.52'],
    ]);
  });

  it('sends each card as soon as it is issued, and marks the order shipped once nothing is left to send', async () => {
    const app = await start();
    const [first, second] = await paidAndBought(app);

    await app.notify(provider.issuedWebhook(first!));
    await app.deliveries();
    expect(app.marketplace('SHOPEE').shipped).toEqual([]);
    await app.notify(provider.issuedWebhook(second!));
    await app.deliveries();

    expect(app.marketplace('SHOPEE').messages.map((m) => m.text)).toEqual(
      [first!, second!].map((key, i) =>
        [
          `Your eSIM: Card ${i + 1} of 2`,
          'Plan: China 1GB/Day · 3 Days',
          "Activate by 2026-03-16 12:00 (Malaysia time). The plan's days start from its first connection.",
          `LPA: ${provider.sales.get(key)!.lpa}`,
        ].join('\n'),
      ),
    );
    expect(app.marketplace('SHOPEE').shipped).toEqual([{ shopCode: 'SP1', externalOrderId: '260115ABC' }]);
    expect((await orders())[0]!.shippedAt).toEqual(app.clock.now());
    // USD 2.48 x 4.00 for each card
    const ledger = await db.financeEntry.findMany();
    expect(ledger.map((e) => [e.source, e.amount.toFixed(2), e.amountMyr.toFixed(2)])).toEqual([
      ['PROVIDER_COST', '-2.48', '-9.92'],
      ['PROVIDER_COST', '-2.48', '-9.92'],
    ]);
  });

  it('sends the same card again when sending failed halfway, and logs no buyer detail or QR code', async () => {
    const app = await start();
    const output = captureLogs();
    const [first, second] = await paidAndBought(app);
    const chat = app.marketplace('SHOPEE');
    const send = chat.sendEsim.bind(chat);
    vi.spyOn(chat, 'sendEsim').mockImplementationOnce(async (shop, id, card) => {
      await send(shop, id, card);
      throw new Error(`Chat refused message: ${card.lpa} for ${buyer.name}`); // the process dies here
    });
    await app.notify(provider.issuedWebhook(first!));
    await app.notify(provider.issuedWebhook(second!));

    await app.deliveries();
    const [halfway] = await cardsOf(db);
    expect([halfway!.status, halfway!.deliveryStartedAt]).toEqual(['ISSUED', app.clock.now()]);
    await app.deliveries();

    const texts = chat.messages.map((m) => m.text);
    expect(texts).toHaveLength(3);
    expect(texts[2]).toBe(texts[0]); // the same card again, after the other one went out
    expect(texts[0]).toContain('Card 1 of 2');
    expect((await cardsOf(db)).map((c) => c.status)).toEqual(['DELIVERED', 'DELIVERED']);
    const logged = output();
    expect(logged).toContain('Delivering card');
    for (const secret of [buyer.name, buyer.phone, buyer.email, provider.sales.get(first!)!.lpa]) {
      expect(logged).not.toContain(secret);
    }
  });
});

describe("buyers' details", () => {
  it('are encrypted on every channel, and their region and repeat purchases are kept', async () => {
    const app = await start();
    await app.placeOrder({ ...websiteOrder, buyer }).expect(200);
    await app.platformHas('SP1', paid());
    await app.platformHas('SP1', paid({ externalOrderId: '260115ABD' }));
    await app.platformHas('LZ1', paid({ items: [{ externalItemId: '1', sku: 'LZ1-CN-DAY-1GB-03D', quantity: 1, unitPriceMyr: new Decimal('14.88') }] }));
    await app.polls();

    const saved = await orders();
    expect(saved.map((o) => [o.externalOrderId, o.buyerRegion, o.isRepeatBuyer])).toEqual([
      ['260115ABC', 'Selangor', false],
      ['260115ABC', 'Selangor', false], // Lazada: another shop
      ['260115ABD', 'Selangor', true],
      ['W1001', 'Selangor', false],
    ]);
    const secrets = app.app.get(Secrets);
    for (const { buyerPii: pii } of saved) {
      const sealed = [pii!.buyerIdEnc, pii!.nameEnc, pii!.phoneEnc, pii!.emailEnc].join(' ');
      for (const detail of Object.values(buyer)) expect(sealed).not.toContain(detail);
      expect(secrets.decrypt(pii!.nameEnc!, pii!.keyVersion)).toBe(buyer.name);
      expect(secrets.decrypt(pii!.phoneEnc!, pii!.keyVersion)).toBe(buyer.phone);
      expect(pii!.purgeAfter.toISOString()).toBe('2026-04-15T03:58:00.000Z'); // placed + 90 days
    }
    for (const call of provider.calls) await app.notify(provider.issuedWebhook(call.idempotencyKey));
  });

  it('say a buyer bought before by when each order was paid, even when an earlier one arrives later', async () => {
    const app = await start();
    const later = paid({ externalOrderId: '260115LATE', placedAt: new Date('2026-01-15T03:58:00Z'), paidAt: new Date('2026-01-15T03:59:00Z') });
    const earlier = paid({ externalOrderId: '260110EARLY', placedAt: new Date('2026-01-10T03:58:00Z'), paidAt: new Date('2026-01-10T03:59:00Z') });
    await app.platformHas('SP1', later);
    await app.pushed('SP1', later.externalOrderId);
    await app.platformHas('SP1', earlier);
    await app.pushed('SP1', earlier.externalOrderId);
    await app.purchases();
    for (const call of provider.calls) await app.notify(provider.issuedWebhook(call.idempotencyKey));

    expect((await db.order.findMany({ orderBy: { paidAt: 'asc' } })).map((o) => [o.externalOrderId, o.isRepeatBuyer])).toEqual([
      ['260110EARLY', false],
      ['260115LATE', true],
    ]);
    expect([provider.calls.length, await db.financeEntry.count({ where: { label: 'eSIM cost' } })]).toEqual([4, 4]);
  });

  it('say so by payment time when an earlier order arrives unpaid, and its payment, earlier than the other, comes later', async () => {
    const app = await start();
    const later = paid({ externalOrderId: '260115LATE' });
    const earlier = paid({ externalOrderId: '260110EARLY', placedAt: new Date('2026-01-10T03:58:00Z'), paidAt: new Date('2026-01-10T03:59:00Z') });
    await app.platformHas('SP1', later);
    await app.pushed('SP1', later.externalOrderId);
    await app.platformHas('SP1', { ...earlier, status: 'UNPAID', channelStatus: 'UNPAID', paidAt: null });
    await app.pushed('SP1', earlier.externalOrderId);
    const flags = async () => (await db.order.findMany({ orderBy: { externalOrderId: 'asc' } })).map((o) => [o.externalOrderId, o.isRepeatBuyer]);
    expect(await flags()).toEqual([['260110EARLY', true], ['260115LATE', false]]); // so far, the paid one came first

    await app.platformHas('SP1', earlier);
    await app.pushed('SP1', earlier.externalOrderId);

    expect(await flags()).toEqual([['260110EARLY', false], ['260115LATE', true]]);
  });

  it('say a buyer bought before even when the details of their first order were deleted', async () => {
    const app = await start();
    const order = (id: string, day: number) => {
      const at = new Date(Date.UTC(2026, 0, 15 + day, 3, 59));
      return paid({ externalOrderId: id, placedAt: at, paidAt: at });
    };
    for (const [id, day] of [['A', 0], ['B', 30]] as const) {
      app.clock.advance(day * DAY);
      await app.platformHas('SP1', order(id, day));
      await app.pushed('SP1', id);
    }
    app.clock.advance(70 * DAY); // day 100: A's details are deleted
    await app.purgeBuyerDetails();
    await app.platformHas('SP1', order('C', 100));
    await app.pushed('SP1', 'C');

    expect((await db.order.findMany({ orderBy: { externalOrderId: 'asc' } })).map((o) => [o.externalOrderId, o.isRepeatBuyer])).toEqual([
      ['A', false],
      ['B', true],
      ['C', true],
    ]);
  });

  it('are kept when they first arrive with the payment', async () => {
    const app = await start();
    await app.platformHas('SP1', unpaid({ buyer: null })); // hidden until paid
    await app.pushed('SP1', '260115ABC');

    await app.platformHas('SP1', paid());
    await app.pushed('SP1', '260115ABC');

    const [saved] = await orders();
    expect([saved!.buyerRegion, app.app.get(Secrets).decrypt(saved!.buyerPii!.emailEnc!, 1)]).toEqual(['Selangor', buyer.email]);
  });

  it('are deleted 90 days after the order was placed', async () => {
    const app = await start();
    await app.platformHas('SP1', paid());
    await app.pushed('SP1', '260115ABC');
    // Placed 2026-01-15 03:58; now 2026-01-15 04:00.
    app.clock.advance(90 * DAY - 2 * MINUTE - 1000);
    await app.purgeBuyerDetails();
    expect(await db.orderBuyerPii.count()).toBe(1);

    app.clock.advance(1000);
    await app.purgeBuyerDetails();

    expect(await db.orderBuyerPii.count()).toBe(0);
    expect(await db.order.findFirstOrThrow()).toMatchObject({ buyerRegion: 'Selangor', isRepeatBuyer: false });
  });

  it('are deleted 90 days after the order was placed as we saved it, whatever a later report says', async () => {
    const app = await start();
    await app.platformHas('SP1', paid({ buyer: null }));
    await app.pushed('SP1', '260115ABC');

    await app.platformHas('SP1', paid({ placedAt: new Date('2026-03-01T00:00:00Z') }));
    await app.pushed('SP1', '260115ABC');

    const [saved] = await orders();
    expect([saved!.placedAt.toISOString(), saved!.buyerPii!.purgeAfter.toISOString()]).toEqual([
      '2026-01-15T03:58:00.000Z',
      '2026-04-15T03:58:00.000Z', // placed + 90 days
    ]);
    await app.purchases();
    expect(provider.calls).toHaveLength(2); // two cards, bought once
    for (const call of provider.calls) await app.notify(provider.issuedWebhook(call.idempotencyKey));
  });

  it('are kept from a report whose items changed after payment: a platform shows them only once paid', async () => {
    const app = await start();
    await app.platformHas('SP1', paid({ buyer: null }));
    await app.pushed('SP1', '260115ABC');

    const changed = paid().items.map((item) => ({ ...item, quantity: 3 }));
    await app.platformHas('SP1', paid({ items: changed }));
    await app.pushed('SP1', '260115ABC');

    const [saved] = await orders();
    expect([await db.orderBuyerPii.count(), saved!.buyerRegion]).toEqual([1, 'Selangor']);
    await app.purchases();
    expect(provider.calls).toHaveLength(2); // the two cards paid for: a change after payment buys nothing
    for (const call of provider.calls) await app.notify(provider.issuedWebhook(call.idempotencyKey));
  });

  it('are not kept again when the order is reported after they were deleted', async () => {
    const app = await start();
    await app.platformHas('SP1', paid());
    await app.pushed('SP1', '260115ABC');
    app.clock.advance(91 * DAY);
    await app.purgeBuyerDetails();
    expect(await db.orderBuyerPii.count()).toBe(0);

    await app.platformHas('SP1', paid());
    await app.pushed('SP1', '260115ABC');

    expect(await db.orderBuyerPii.count()).toBe(0);
    await app.purchases();
    expect(provider.calls).toHaveLength(2); // two cards, bought once
    for (const call of provider.calls) await app.notify(provider.issuedWebhook(call.idempotencyKey));
  });
});

/** Everything the application logs from now on. */
function captureLogs(): () => string {
  const written: string[] = [];
  for (const stream of [process.stdout, process.stderr]) {
    vi.spyOn(stream, 'write').mockImplementation((text) => written.push(String(text)) > 0);
  }
  Logger.overrideLogger(new AppLogger());
  onTestFinished(() => {
    Logger.overrideLogger(undefined as never);
    vi.restoreAllMocks();
  });
  return () => written.join('');
}
