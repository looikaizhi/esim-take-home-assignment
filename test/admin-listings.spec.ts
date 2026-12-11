import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListingDetail, ListingSummary, PriceChange, ReportPage, TodoEntry } from '../src/admin/api.js';
import { ProductSync, ProductSyncJob } from '../src/catalog/product-sync.js';
import { PricePublishJob } from '../src/pricing/price-publish-job.js';
import { Decimal } from '../src/shared/money.js';
import { logIn } from './support/admin.js';
import { catalogueOf, seedProducts, shortTrip } from './support/catalogue.js';
import { useTestDatabase } from './support/database.js';
import { FakeProvider } from './support/fake-provider.js';
import { MINUTE, oneCard, startFlow } from './support/flow.js';
import { assertInvariants } from './support/invariants.js';

const db = useTestDatabase();
let provider: FakeProvider;

// Four China day passes in one listing: RM 6.60, 9.84, 14.88 and 29.64.
beforeEach(async () => {
  provider = new FakeProvider();
  await seedProducts(db, Object.values(shortTrip));
  provider.products = await catalogueOf(db);
});
afterEach(() => assertInvariants(db, provider));

async function start() {
  const app = await startFlow(provider);
  const admin = await logIn(app.app);
  const publish = () => {
    app.clock.advance(MINUTE);
    return app.app.get(PricePublishJob).runOnce();
  };
  await app.polls();
  await publish();
  return {
    ...app,
    admin,
    publish,
    /** The provider's costs from now on, read and published as far as they can be by themselves. */
    async costs(costs: Record<string, string>) {
      provider.products = provider.products.map((p) => (costs[p.productCode] ? { ...p, netPriceUsd: new Decimal(costs[p.productCode]!) } : p));
      await app.app.get(ProductSync).run();
      await publish();
    },
    listings: async (shop: string): Promise<ListingSummary[]> => (await admin.get(`listings?shop=${shop}`).expect(200)).body,
    listing: async (shop = 'SP1'): Promise<ListingDetail> => (await admin.get(`listings/${(await listingOf(shop)).id}`).expect(200)).body,
    changes: async (): Promise<PriceChange[]> => (await admin.get('price-changes').expect(200)).body,
    todo: async (): Promise<TodoEntry[]> => (await admin.get('todo').expect(200)).body,
  };
}
type App = Awaited<ReturnType<typeof start>>;

const listingOf = (shop: string) => db.listing.findFirstOrThrow({ where: { shop: { code: shop } } });
const idOf = async (sku: string) => (await db.listingVariation.findUniqueOrThrow({ where: { sku } })).id;
/** Each option: target price, the price buyers see, and its state. */
const prices = async (app: App, shop = 'SP1') =>
  (await app.listing(shop)).options.map((o) => [`${o.data} ${o.days}D`, o.targetMyr, o.publishedMyr, o.state]);
const approve = (app: App, prices: [variationId: string, priceMyr: string][]) =>
  app.admin.post('price-changes/approve', { prices: prices.map(([variationId, priceMyr]) => ({ variationId, priceMyr })) });

describe('the listings page', () => {
  it("shows each shop's listings, with the target price of every option next to the one buyers see", async () => {
    const app = await start();

    expect((await app.admin.get('shops').expect(200)).body).toEqual([
      { code: 'WEB', name: 'Website', channel: 'WEBSITE' },
      { code: 'SP1', name: 'Shopee MY shop 1', channel: 'SHOPEE' },
      { code: 'SP2', name: 'Shopee MY shop 2', channel: 'SHOPEE' },
      { code: 'LZ1', name: 'Lazada MY shop', channel: 'LAZADA' },
    ]);
    const { id } = await listingOf('SP1');
    expect(await app.listings('SP1')).toEqual([
      {
        id,
        code: 'CN-DAY-1-3GB-01-03D',
        title: 'China eSIM Daily 1/3GB · 1–3 Days',
        optionCount: 4,
        lowestMyr: '6.60',
        highestMyr: '29.64',
        paused: false,
        needApproval: 0,
        pushErrors: 0,
        belowCost: 0,
      },
    ]);
    const listing = await app.listing();
    expect(listing).toMatchObject({ id, shopCode: 'SP1', channel: 'SHOPEE', problem: null });
    expect(listing.options[0]).toEqual({
      variationId: await idOf('SP1-CN-DAY-1GB-01D'),
      sku: 'SP1-CN-DAY-1GB-01D',
      data: '1GB/Day',
      days: 1,
      costMyr: '4.40', // 1.10 x 4.00
      defaultMyr: '6.60',
      overrideMyr: null,
      targetMyr: '6.60',
      publishedMyr: '6.60',
      onSale: true,
      state: 'published',
      needsApproval: false,
      pushError: null,
      belowCost: false,
    });
    expect(await prices(app)).toEqual([
      ['1GB/Day 1D', '6.60', '6.60', 'published'],
      ['1GB/Day 2D', '9.84', '9.84', 'published'],
      ['1GB/Day 3D', '14.88', '14.88', 'published'],
      ['3GB/Day 3D', '29.64', '29.64', 'published'],
    ]);
    await app.admin.get('listings/unknown').expect(404);
    await app.admin.get('listings').expect(400);
  });

  it('shows what waits for approval, could not be sent, is below cost, or is no longer sold', async () => {
    const app = await start();
    await app.costs({ [shortTrip.oneGb2Days]: '2.10' }); // RM 12.60: +28.05%
    vi.spyOn(app.marketplace('SHOPEE'), 'pushPrices').mockRejectedValue(new Error('Rate limited'));
    await app.admin.post(`variations/${await idOf('SP1-CN-DAY-1GB-01D')}/price`, { priceMyr: '5.00' }).expect(204); // RM 4.10 after 18%
    await db.providerProduct.update({ where: { productCode: shortTrip.threeGb3Days }, data: { active: false } });

    expect((await app.listing()).options.map((o) => [o.targetMyr, o.publishedMyr, o.state, o.belowCost, o.onSale])).toEqual([
      ['5.00', '6.60', 'push-error', true, true],
      ['12.60', '9.84', 'needs-approval', true, true], // RM 8.07 after 18%, and it costs RM 8.40 now
      ['14.88', '14.88', 'push-error', false, true],
      ['29.64', '29.64', 'push-error', false, false],
    ]);
    expect((await app.listings('SP1'))[0]).toMatchObject({ paused: false, needApproval: 1, pushErrors: 4, belowCost: 2 });
  });

  it('sets a price, and goes back to the default one', async () => {
    const app = await start();
    const id = await idOf('SP1-CN-DAY-1GB-03D');

    await app.admin.post(`variations/${id}/price`, { priceMyr: '16.00' }).expect(204);
    expect((await app.listing()).options[2]).toMatchObject({ defaultMyr: '14.88', overrideMyr: '16.00', targetMyr: '16.00', publishedMyr: '16.00' });
    await app.admin.post(`variations/${id}/price`, { priceMyr: null }).expect(204);

    expect((await app.listing()).options[2]).toMatchObject({ defaultMyr: '14.88', overrideMyr: null, targetMyr: '14.88', publishedMyr: '14.88' });
    await app.admin.post(`variations/${id}/price`, {}).expect(400);
  });

  it('keeps the price it has when the default one cannot be published', async () => {
    const app = await start();
    const id = await idOf('SP1-CN-DAY-1GB-03D');
    await app.admin.post(`variations/${id}/price`, { priceMyr: '20.00' }).expect(204);
    const push = vi.spyOn(app.marketplace('SHOPEE'), 'pushPrices').mockRejectedValue(new Error('Rate limited'));

    const refused = await app.admin.post(`variations/${id}/price`, { priceMyr: null }).expect(409);

    expect(refused.body.message).toBe('It keeps its price, as the default one could not be published: Price: Rate limited');
    push.mockRestore();
    await app.publish();
    expect((await app.listing()).options[2]).toMatchObject({ overrideMyr: '20.00', publishedMyr: '20.00', state: 'published' });
  });

  it("refuses a price that would break Shopee's 7x, and says why; Lazada has no such limit", async () => {
    const app = await start();

    const refused = await app.admin.post(`variations/${await idOf('SP1-CN-DAY-3GB-03D')}/price`, { priceMyr: '46.21' }).expect(409);

    expect(refused.body.message).toBe('Shopee listing CN-DAY-1-3GB-01-03D: its highest price, RM 46.21, is more than 7 × its lowest, RM 6.60');
    expect((await prices(app))[3]).toEqual(['3GB/Day 3D', '29.64', '29.64', 'published']);
    await app.admin.post(`variations/${await idOf('LZ1-CN-DAY-3GB-03D')}/price`, { priceMyr: '46.21' }).expect(204);
  });

  it('mends a listing that a cost change has paused, one price at a time', async () => {
    const app = await start();
    await app.admin.post(`variations/${await idOf('SP1-CN-DAY-3GB-03D')}/price`, { priceMyr: '46.20' }).expect(204); // exactly 7x
    // RM 5.70 and RM 8.10, each less than 20% down.
    await app.costs({ [shortTrip.oneGb1Day]: '0.95', [shortTrip.oneGb2Days]: '1.35' });
    expect((await app.listing()).problem).toContain('RM 46.20, is more than 7 × its lowest, RM 5.70');
    expect(await prices(app)).toEqual([
      ['1GB/Day 1D', '5.70', '6.60', 'paused'],
      ['1GB/Day 2D', '8.10', '9.84', 'paused'],
      ['1GB/Day 3D', '14.88', '14.88', 'paused'],
      ['3GB/Day 3D', '46.20', '46.20', 'paused'],
    ]);
    expect((await app.listings('SP1'))[0]).toMatchObject({ paused: true });

    // Still more than 7 x 5.70 = 39.90, so nothing is published yet; but it is kept.
    await app.admin.post(`variations/${await idOf('SP1-CN-DAY-3GB-03D')}/price`, { priceMyr: '42.00' }).expect(204);
    expect((await prices(app))[3]).toEqual(['3GB/Day 3D', '42.00', '46.20', 'paused']);
    await app.admin.post(`variations/${await idOf('SP1-CN-DAY-1GB-01D')}/price`, { priceMyr: '6.00' }).expect(204);

    expect(await prices(app)).toEqual([
      ['1GB/Day 1D', '6.00', '6.00', 'published'],
      ['1GB/Day 2D', '8.10', '8.10', 'published'],
      ['1GB/Day 3D', '14.88', '14.88', 'published'],
      ['3GB/Day 3D', '42.00', '42.00', 'published'],
    ]);
  });

  it('is where every entry about a price leads', async () => {
    const app = await start();
    await app.costs({ [shortTrip.oneGb2Days]: '2.10' });
    const { id } = await listingOf('LZ1');

    const entry = (await app.todo()).find((e) => e.detail.startsWith('LZ1'))!;
    expect(entry.action).toMatchObject({ kind: 'price', listingId: id });
  });

  it('counts as one thing to do, however many of its prices need the same', async () => {
    const app = await start();
    await app.costs({ [shortTrip.oneGb2Days]: '2.10', [shortTrip.oneGb3Days]: '3.50' }); // RM 12.60 and RM 21.00
    const waiting = async () => (await app.todo()).filter((e) => e.title === 'A price changes by more than 20%');

    expect(await waiting()).toHaveLength(4); // one for each shop
    const [entry] = (await waiting()).filter((e) => e.detail.startsWith('SP1'));
    expect(entry!.detail).toBe('SP1-CN-DAY-1GB-02D: RM 9.84 → RM 12.60 (+28.05%), and 1 more');
    expect(entry!.action).toMatchObject({ kind: 'price', approve: null }); // to be looked at first
    await approve(app, [[await idOf('SP1-CN-DAY-1GB-02D'), '12.60'], [await idOf('SP1-CN-DAY-1GB-03D'), '21.00']]).expect(204);
    expect(await waiting()).toHaveLength(3);
  });
});

describe('large price changes', () => {
  it('are listed for every shop, and approved one by one or many at once', async () => {
    const app = await start();
    expect(await app.changes()).toEqual([]);
    await app.costs({ [shortTrip.oneGb2Days]: '2.10', [shortTrip.oneGb3Days]: '1.50' }); // RM 12.60 and RM 9.00

    const changes = await app.changes();
    expect(changes.map((c) => [c.sku, c.publishedMyr, c.newMyr, c.change]).sort()).toEqual(
      ['LZ1', 'SP1', 'SP2', 'WEB'].flatMap((shop) => [
        [`${shop}-CN-DAY-1GB-02D`, '9.84', '12.60', '+28.05%'],
        [`${shop}-CN-DAY-1GB-03D`, '14.88', '9.00', '-39.52%'],
      ]),
    );
    const of = (shop: string) => changes.filter((c) => c.shopCode === shop).map((c): [string, string] => [c.variationId, c.newMyr]);
    await approve(app, [[await idOf('SP1-CN-DAY-1GB-02D'), '12.60']]).expect(204);
    expect((await app.changes()).filter((c) => c.shopCode === 'SP1').map((c) => c.sku)).toEqual(['SP1-CN-DAY-1GB-03D']);
    await approve(app, [...of('SP2'), ...of('LZ1')]).expect(204);

    expect((await app.changes()).map((c) => c.shopCode)).toEqual(expect.arrayContaining(['SP1', 'WEB']));
    expect(await app.changes()).toHaveLength(3);
    expect(await prices(app, 'SP2')).toEqual([
      ['1GB/Day 1D', '6.60', '6.60', 'published'],
      ['1GB/Day 2D', '12.60', '12.60', 'published'],
      ['1GB/Day 3D', '9.00', '9.00', 'published'],
      ['3GB/Day 3D', '29.64', '29.64', 'published'],
    ]);
    await approve(app, []).expect(400);
  });

  it('of one listing are taken together, when they keep its limit only together', async () => {
    const app = await start();
    // RM 12.00 for the cheapest, and RM 60.00 for the dearest: more than 7 x 6.60 = 46.20.
    await app.costs({ [shortTrip.oneGb1Day]: '2.00', [shortTrip.threeGb3Days]: '10.00' });
    const [cheapest, dearest] = [await idOf('SP1-CN-DAY-1GB-01D'), await idOf('SP1-CN-DAY-3GB-03D')];

    const refused = await approve(app, [[dearest, '60.00']]).expect(409);
    expect(refused.body.message).toContain('RM 60.00, is more than 7 × its lowest, RM 6.60');
    await approve(app, [[dearest, '60.00'], [cheapest, '12.00']]).expect(204);

    expect((await prices(app)).map(([, , published]) => published)).toEqual(['12.00', '9.84', '14.88', '60.00']);
  });

  it('that one platform refuses do not hold up those of the others', async () => {
    const app = await start();
    await app.costs({ [shortTrip.oneGb2Days]: '2.10' });
    const push = vi.spyOn(app.marketplace('LAZADA'), 'pushPrices').mockRejectedValue(new Error('Rate limited'));

    const refused = await approve(app, (await app.changes()).map((c) => [c.variationId, c.newMyr])).expect(409);

    expect(refused.body.message).toBe('China eSIM Daily 1/3GB · 1–3 Days (LZ1) is not published, approve it again: Price: Rate limited');
    expect((await app.changes()).map((c) => c.shopCode)).toEqual(['LZ1']);
    push.mockRestore();
    await approve(app, [[await idOf('LZ1-CN-DAY-1GB-02D'), '12.60']]).expect(204);
    expect(await app.changes()).toEqual([]);
  });

  it('are not published when they are no longer those the admin saw', async () => {
    const app = await start();
    await app.costs({ [shortTrip.oneGb2Days]: '2.10' });
    const [seen] = await app.changes();
    await app.costs({ [shortTrip.oneGb2Days]: '0.20' }); // a mistake, meanwhile

    const refused = await approve(app, [[seen!.variationId, seen!.newMyr]]).expect(409);

    expect(refused.body.message).toBe(`The price of ${seen!.sku} has changed again: look at it first`);
    expect((await app.changes()).map((c) => [c.publishedMyr, c.newMyr])).toEqual(Array.from({ length: 4 }, () => ['9.84', '1.20']));
    await approve(app, [['gone', '1.20']]).expect(409);
  });

  it('can be approved while their listing is paused, when that mends it', async () => {
    const app = await start();
    // The dearest rises by less than 20% at a time, to RM 46.32: more than 7 x 6.60. The cheapest, to RM 12.00, waits.
    await app.costs({ [shortTrip.threeGb3Days]: '5.90' });
    await app.costs({ [shortTrip.threeGb3Days]: '7.05' });
    await app.costs({ [shortTrip.threeGb3Days]: '7.72', [shortTrip.oneGb1Day]: '2.00' });
    expect((await app.listing()).options.map((o) => [o.publishedMyr, o.targetMyr, o.state, o.needsApproval])).toEqual([
      ['6.60', '12.00', 'paused', true],
      ['9.84', '9.84', 'paused', false],
      ['14.88', '14.88', 'paused', false],
      ['42.30', '46.32', 'paused', false],
    ]);

    await approve(app, [[await idOf('SP1-CN-DAY-1GB-01D'), '12.00']]).expect(204);

    expect((await prices(app)).map(([, , published, state]) => [published, state])).toEqual([
      ['12.00', 'published'],
      ['9.84', 'published'],
      ['14.88', 'published'],
      ['46.32', 'published'],
    ]);
  });
});

describe('the report page', () => {
  it('reports on the days asked for, with the names of destinations', async () => {
    const app = await start();
    await app.placeOrder(oneCard).expect(200);

    const report: ReportPage = (await app.admin.get('report?from=2026-01-15&to=2026-01-15').expect(200)).body;
    // 14.88 less 3% (0.45), and 9.92 that it will cost
    const figures = { cards: 1, refundedCards: 0, refundRatePercent: '0.00', profitMyr: '4.51', estimated: true };
    expect(report).toEqual({ rows: [{ channel: 'WEBSITE', destination: 'China', type: 'DAILY_PACK', ...figures }], total: figures });
    expect((await app.admin.get('report?from=2026-01-16&to=2026-01-31').expect(200)).body.rows).toEqual([]);

    expect((await app.admin.get('report?from=2026-02-01&to=2026-01-31').expect(400)).body.message).toBe('2026-02-01 is after 2026-01-31');
    await app.admin.get('report?from=2026-02-01').expect(400);
  });
});

describe("the provider's product list", () => {
  it('that cannot be read is something to do, until it can', async () => {
    const app = await start();
    provider.productListError = new Error('Provider unreachable');
    await app.app.get(ProductSyncJob).runOnce();

    const [entry, ...others] = await app.todo();
    expect(others).toEqual([]);
    expect(entry).toMatchObject({ urgency: 'money', title: "The provider's product list could not be taken over", action: { kind: 'sync-products' } });
    expect(entry!.detail).toContain('Provider unreachable');
    expect((await app.admin.post('products/sync').expect(502)).body.message).toBe('Provider unreachable');
    provider.productListError = null;
    await app.admin.post('products/sync').expect(204);

    expect(await app.todo()).toEqual([]);
  });

  it('that holds a product outside every band says which', async () => {
    const app = await start();
    provider.products = [...provider.products, { ...provider.products[0]!, productCode: 'NEW-DEST', destination: 'CN', usageDays: 45 }];
    await app.app.get(ProductSyncJob).runOnce();

    expect((await app.todo()).map((e) => e.detail)).toEqual([
      'Listings of shop LZ1 were not saved: Product NEW-DEST fits no listing: add a band for it. Prices, stock or new products may be missing. We try again every hour',
    ]);
  });
});
