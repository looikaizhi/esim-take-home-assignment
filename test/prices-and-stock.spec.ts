import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProductSync } from '../src/catalog/product-sync.js';
import { PricePublishJob } from '../src/pricing/price-publish-job.js';
import { PricePublisher } from '../src/pricing/price-publisher.js';
import type { ListingDetail, TodoEntry } from '../src/admin/api.js';
import { logIn } from './support/admin.js';
import { PriceRefused, PricingAdmin } from '../src/pricing/pricing-admin.js';
import { PricingIssues, type PricingIssue } from '../src/pricing/pricing-issues.js';
import { Decimal } from '../src/shared/money.js';
import { catalogueOf, seedProducts, shortTrip } from './support/catalogue.js';
import { useTestDatabase } from './support/database.js';
import { FakeProvider } from './support/fake-provider.js';
import { MINUTE, startFlow } from './support/flow.js';
import type { InMemoryMarketplace } from './support/in-memory-marketplace.js';
import { assertInvariants } from './support/invariants.js';
import { signal } from './support/signal.js';

const db = useTestDatabase();
let provider: FakeProvider;
const LISTING = 'CN-DAY-1-3GB-01-03D'; // Shopee and Lazada; the website's is CN-DAY

beforeEach(async () => {
  provider = new FakeProvider();
  await seedProducts(db, Object.values(shortTrip));
  provider.products = await catalogueOf(db);
});
afterEach(() => assertInvariants(db, provider));

async function start() {
  const app = await startFlow(provider);
  return {
    ...app,
    /** A minute later: the job publishes at most once a minute. */
    publish: () => {
      app.clock.advance(MINUTE);
      return app.app.get(PricePublishJob).runOnce();
    },
    syncProducts: () => app.app.get(ProductSync).run(),
    pricing: app.app.get(PricingAdmin),
    issues: () => app.app.get(PricingIssues).list(),
    shopee: app.marketplace('SHOPEE'),
    lazada: app.marketplace('LAZADA'),
  };
}

/** The provider's list from now on: these costs changed, these products gone. */
function providerSells(costs: Record<string, string>, gone: string[] = []) {
  provider.products = provider.products
    .filter((p) => !gone.includes(p.productCode))
    .map((p) => (costs[p.productCode] ? { ...p, netPriceUsd: new Decimal(costs[p.productCode]!) } : p));
}

const variation = (sku: string) => db.listingVariation.findUniqueOrThrow({ where: { sku } });
const published = async (...skus: string[]) =>
  Promise.all(skus.map(async (sku) => (await variation(sku)).publishedPriceMyr?.toFixed(2) ?? null));
const pushes = (marketplace: { pricePushes: { shopCode: string; listingCode: string; prices: [string, string][] }[] }, shopCode: string) =>
  marketplace.pricePushes.filter((p) => p.shopCode === shopCode);

describe('prices', () => {
  it('are published as cost x 1.5 x 4.00, one call per listing, and recorded once the platform takes them', async () => {
    const app = await start();
    expect(await published('SP1-CN-DAY-1GB-01D')).toEqual([null]); // never sent

    await app.publish();
    await app.publish(); // nothing left to send

    expect(pushes(app.shopee, 'SP1')).toEqual([
      {
        shopCode: 'SP1',
        listingCode: LISTING,
        prices: [
          ['SP1-CN-DAY-1GB-01D', '6.60'],
          ['SP1-CN-DAY-1GB-02D', '9.84'],
          ['SP1-CN-DAY-1GB-03D', '14.88'],
          ['SP1-CN-DAY-3GB-03D', '29.64'],
        ],
      },
    ]);
    expect(pushes(app.lazada, 'LZ1')).toHaveLength(1);
    expect(await published('SP1-CN-DAY-1GB-01D', 'SP2-CN-DAY-3GB-03D', 'LZ1-CN-DAY-1GB-02D', 'WEB-CN-DAY-1GB-03D')).toEqual([
      '6.60',
      '29.64',
      '9.84',
      '14.88',
    ]);
  });

  it('show why a push failed, and are sent again until the platform takes them', async () => {
    const app = await start();
    const push = app.shopee.pushPrices.bind(app.shopee);
    vi.spyOn(app.shopee, 'pushPrices').mockImplementation(async (shop, listing, prices) => {
      if (shop.code === 'SP1' && vi.mocked(app.shopee.pushPrices).mock.calls.length <= 2) throw new Error('Rate limited');
      return push(shop, listing, prices);
    });

    await app.publish();
    expect(await variation('SP1-CN-DAY-1GB-01D')).toMatchObject({ publishedPriceMyr: null, priceError: 'Rate limited' });
    await app.publish();

    expect(await variation('SP1-CN-DAY-1GB-01D')).toMatchObject({ priceError: null });
    expect(await published('SP1-CN-DAY-1GB-01D')).toEqual(['6.60']);
  });

  it('show a push that failed without a message by its name, so that it is never blank', async () => {
    const app = await start();
    vi.spyOn(app.shopee, 'pushPrices').mockRejectedValue(new TypeError());

    await app.publish();

    expect(await variation('SP1-CN-DAY-1GB-01D')).toMatchObject({ publishedPriceMyr: null, priceError: 'TypeError' });
    expect((await app.issues()).find((i) => i.kind === 'push-error' && i.sku === 'SP1-CN-DAY-1GB-01D')?.detail).toBe('Price: TypeError');
  });

  it('follow a cost change of up to 20% by themselves, and wait for an admin beyond that', async () => {
    const app = await start();
    await app.publish();
    providerSells({ [shortTrip.oneGb1Day]: '1.32', [shortTrip.oneGb2Days]: '2.10' }); // RM 7.92 (+20.00%), RM 12.60 (+28.05%)

    await app.syncProducts();
    await app.publish();

    expect(pushes(app.shopee, 'SP1').at(-1)!.prices.slice(0, 2)).toEqual([
      ['SP1-CN-DAY-1GB-01D', '7.92'],
      ['SP1-CN-DAY-1GB-02D', '9.84'], // the old price stays
    ]);
    expect((await app.issues()).filter((i) => i.kind === 'needs-approval').map((i) => [i.sku, i.detail])).toEqual([
      ['LZ1-CN-DAY-1GB-02D', 'RM 9.84 → RM 12.60 (+28.05%)'],
      ['SP1-CN-DAY-1GB-02D', 'RM 9.84 → RM 12.60 (+28.05%)'],
      ['SP2-CN-DAY-1GB-02D', 'RM 9.84 → RM 12.60 (+28.05%)'],
      ['WEB-CN-DAY-1GB-02D', 'RM 9.84 → RM 12.60 (+28.05%)'],
    ]);

    await app.pricing.approve([{ variationId: (await variation('SP1-CN-DAY-1GB-02D')).id, priceMyr: '12.60' }]);

    expect(await published('SP1-CN-DAY-1GB-02D', 'SP2-CN-DAY-1GB-02D')).toEqual(['12.60', '9.84']);

    providerSells({ [shortTrip.oneGb1Day]: '1.59' }); // RM 9.54: +20.45% on RM 7.92
    await app.syncProducts();
    await app.publish();
    expect(await published('SP1-CN-DAY-1GB-01D')).toEqual(['7.92']);
  });

  it('tell the admin when an approved price could not be sent, so that it can be approved again', async () => {
    const app = await start();
    await app.publish();
    providerSells({ [shortTrip.oneGb2Days]: '2.10' });
    await app.syncProducts();
    await app.publish();
    vi.spyOn(app.shopee, 'pushPrices').mockRejectedValueOnce(new Error('Rate limited'));

    await expect(app.pricing.approve([{ variationId: (await variation('SP1-CN-DAY-1GB-02D')).id, priceMyr: '12.60' }])).rejects.toThrow('Rate limited');
    expect(await published('SP1-CN-DAY-1GB-02D')).toEqual(['9.84']);
  });

  it('go to the default at once when an admin clears their own price', async () => {
    const app = await start();
    await app.publish();
    const id = (await variation('SP1-CN-DAY-1GB-03D')).id;
    await app.pricing.setOverride(id, '16.00');
    providerSells({ [shortTrip.oneGb3Days]: '3.50' }); // RM 21.00
    await app.syncProducts();

    await app.pricing.setOverride(id, null);

    expect(await published('SP1-CN-DAY-1GB-03D')).toEqual(['21.00']);
  });

  it("set by an admin are published at once, on that channel only, and do not follow the cost", async () => {
    const app = await start();
    await app.publish();

    await app.pricing.setOverride((await variation('SP1-CN-DAY-1GB-03D')).id, '16.00');

    expect(pushes(app.shopee, 'SP1')).toHaveLength(2);
    expect(await published('SP1-CN-DAY-1GB-03D', 'SP2-CN-DAY-1GB-03D', 'WEB-CN-DAY-1GB-03D')).toEqual(['16.00', '14.88', '14.88']);

    providerSells({ [shortTrip.oneGb3Days]: '4.00' }); // RM 24.00
    await app.syncProducts();
    await app.publish();
    expect(await published('SP1-CN-DAY-1GB-03D')).toEqual(['16.00']);
    const issues = (await app.issues()).filter((i) => i.sku === 'SP1-CN-DAY-1GB-03D');
    // Not waiting for approval; but RM 16.00 less 18% is now below the cost of RM 16.00.
    expect(issues.map((i) => [i.kind, i.detail])).toEqual([['below-cost', 'RM 13.12 after the fee, cost RM 16.00']]);
  });

  it("set by an admin are refused when they would break Shopee's 7x: exactly 7.00x passes", async () => {
    const app = await start();
    await app.publish();
    const threeGb = (await variation('SP1-CN-DAY-3GB-03D')).id;

    // The listing's lowest price is RM 6.60, and 6.60 x 7 = 46.20.
    await expect(app.pricing.setOverride(threeGb, '46.21')).rejects.toThrow(PriceRefused);
    await expect(app.pricing.setOverride(threeGb, '46.21')).rejects.toThrow('more than 7 × its lowest, RM 6.60');
    expect(await published('SP1-CN-DAY-3GB-03D')).toEqual(['29.64']);
    await app.pricing.setOverride(threeGb, '46.20');

    expect(await published('SP1-CN-DAY-3GB-03D')).toEqual(['46.20']);
    await expect(app.pricing.setOverride(threeGb, '46.205')).rejects.toThrow('more than 2 decimal places');
  });

  it("set by two admins at once are checked one after the other, so that together they never break Shopee's 7x", async () => {
    const app = await start();
    await app.publish();
    const threeGb = await variation('SP1-CN-DAY-3GB-03D');
    const [lowest] = await db.listingVariation.findMany({ where: { listingId: threeGb.listingId }, orderBy: { publishedPriceMyr: 'asc' } });
    expect(lowest!.publishedPriceMyr?.toFixed(2)).toBe('6.60');

    // Each alone keeps the listing within 7x: 29.64 / 5.00, and 46.20 / 6.60. Together, 46.20 / 5.00 would be 9.24x.
    const results = await Promise.allSettled([app.pricing.setOverride(lowest!.id, '5.00'), app.pricing.setOverride(threeGb.id, '46.20')]);

    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: expect.any(PriceRefused) });
    const overrides = (await db.listingVariation.findMany({ where: { listingId: threeGb.listingId, priceOverrideMyr: { not: null } } })).map((v) => v.priceOverrideMyr!.toFixed(2));
    expect(overrides).toHaveLength(1);
  });

  it('stop for a whole listing when a cost change would break 7x, and the admin is told', async () => {
    const app = await start();
    await app.publish();
    await app.pricing.setOverride((await variation('SP1-CN-DAY-3GB-03D')).id, '44.00');
    // RM 5.70: 44.00 / 5.70 is 7.72. And a change of its own elsewhere in the listing: RM 10.20, +3.66%.
    providerSells({ [shortTrip.oneGb1Day]: '0.95', [shortTrip.oneGb2Days]: '1.70' });

    await app.syncProducts();
    await app.publish();

    expect(await published('SP1-CN-DAY-1GB-01D', 'SP1-CN-DAY-1GB-02D', 'SP2-CN-DAY-1GB-01D')).toEqual(['6.60', '9.84', '5.70']);
    const [{ options, ...paused }, ...others] = (await app.issues()).filter((i) => i.kind === 'paused') as [PricingIssue];
    expect(others).toEqual([]);
    expect(options.map((o) => [o.sku, o.priceMyr]).sort()).toEqual([
      ['SP1-CN-DAY-1GB-01D', '5.70'],
      ['SP1-CN-DAY-1GB-02D', '10.20'],
      ['SP1-CN-DAY-1GB-03D', '14.88'],
      ['SP1-CN-DAY-3GB-03D', '44.00'],
    ]);
    expect(paused).toEqual({
      kind: 'paused',
      shopCode: 'SP1',
      listingId: expect.any(String),
      listingCode: LISTING,
      sku: null,
      detail: 'Shopee listing CN-DAY-1-3GB-01-03D: its highest price, RM 44.00, is more than 7 × its lowest, RM 5.70',
    });
  });

  it('are flagged when what is left after the channel fee is below the cost', async () => {
    const app = await start();
    await app.publish();

    // RM 4.50 less Shopee's 18% is RM 3.69, below the cost of USD 1.10 x 4.00 = RM 4.40.
    const { id } = await variation('SP1-CN-DAY-1GB-01D');
    await app.pricing.setOverride(id, '4.50');

    expect((await app.issues()).filter((i) => i.kind === 'below-cost')).toEqual([
      {
        kind: 'below-cost',
        shopCode: 'SP1',
        listingId: expect.any(String),
        listingCode: LISTING,
        sku: 'SP1-CN-DAY-1GB-01D',
        detail: 'RM 3.69 after the fee, cost RM 4.40',
        options: [{ variationId: id, sku: 'SP1-CN-DAY-1GB-01D', priceMyr: '4.50' }],
      },
    ]);
  });

  it('are flagged when the price buyers still see is below the cost, while a new one could not be published', async () => {
    const app = await start();
    await app.publish();
    providerSells({ [shortTrip.oneGb3Days]: '4.00' }); // costs RM 16.00 now
    await app.syncProducts();
    const { id, listingId } = await variation('SP1-CN-DAY-1GB-03D');
    const admin = await logIn(app.app);
    const belowCost = async () =>
      ((await admin.get('todo').expect(200)).body as TodoEntry[])
        .filter((e) => e.title === 'A price is below cost after the fee' && e.detail.startsWith('SP1-CN-DAY-1GB-03D'))
        .map((e) => e.detail);
    vi.spyOn(app.shopee, 'pushPrices').mockRejectedValueOnce(new Error('Shopee is down'));

    await admin.post(`variations/${id}/price`, { priceMyr: '24.00' }).expect(204);

    // RM 24.00 leaves 19.68 after the fee; but buyers still pay RM 14.88, which leaves 12.20.
    expect(await published('SP1-CN-DAY-1GB-03D')).toEqual(['14.88']);
    expect(await belowCost()).toEqual(['SP1-CN-DAY-1GB-03D: on sale at RM 14.88: RM 12.20 after the fee, cost RM 16.00']);
    const { body } = await admin.get(`listings/${listingId}`).expect(200);
    expect((body as ListingDetail).options.find((o) => o.sku === 'SP1-CN-DAY-1GB-03D')).toMatchObject({ publishedMyr: '14.88', targetMyr: '24.00', belowCost: true });

    // RM 18.00 would lose too: 14.76 after the fee.
    vi.spyOn(app.shopee, 'pushPrices').mockRejectedValueOnce(new Error('Shopee is down'));
    await admin.post(`variations/${id}/price`, { priceMyr: '18.00' }).expect(204);
    expect(await belowCost()).toEqual([
      'SP1-CN-DAY-1GB-03D: on sale at RM 14.88: RM 12.20 after the fee; to be RM 18.00: RM 14.76 after the fee, cost RM 16.00',
    ]);

    await app.publish();
    expect(await published('SP1-CN-DAY-1GB-03D')).toEqual(['18.00']);
    expect(await belowCost()).toEqual(['SP1-CN-DAY-1GB-03D: RM 14.76 after the fee, cost RM 16.00']);
  });
});

describe('stock', () => {
  const inStock = async (...skus: string[]) => Promise.all(skus.map(async (sku) => (await variation(sku)).publishedInStock));
  const skus = ['SP1-CN-DAY-1GB-02D', 'SP2-CN-DAY-1GB-02D', 'LZ1-CN-DAY-1GB-02D', 'WEB-CN-DAY-1GB-02D'];

  it('goes to 0 on every channel when the provider stops selling a product, and comes back with it', async () => {
    const app = await start();
    await app.publish();

    providerSells({}, [shortTrip.oneGb2Days]);
    await app.syncProducts();
    await app.publish();
    expect(await inStock(...skus)).toEqual([false, false, false, false]);
    expect(app.shopee.stockPushes).toEqual([
      { shopCode: 'SP1', sku: 'SP1-CN-DAY-1GB-02D', inStock: false },
      { shopCode: 'SP2', sku: 'SP2-CN-DAY-1GB-02D', inStock: false },
    ]);
    expect(await db.listingVariation.count({ where: { sku: { in: skus } } })).toBe(4); // still listed

    provider.products = await catalogueOf(db);
    await app.syncProducts();
    await app.publish();
    expect(await inStock(...skus)).toEqual([true, true, true, true]);
  });

  it('is left alone when the provider lists a product twice, as another one is then missing', async () => {
    const app = await start();
    await app.publish();
    const [first, , ...rest] = provider.products;
    provider.products = [first!, first!, ...rest]; // as many as before

    await expect(app.syncProducts()).rejects.toThrow('listed a product twice');
    await app.publish();

    expect(await db.providerProduct.count({ where: { active: false } })).toBe(0);
    expect([app.shopee.stockPushes, app.lazada.stockPushes]).toEqual([[], []]);
  });

  it('is left alone when a page of the product list cannot be read', async () => {
    const app = await start();
    await app.publish();
    providerSells({}, [shortTrip.oneGb2Days]);
    provider.productListError = new Error('Page 4 of the product list failed');

    await expect(app.syncProducts()).rejects.toThrow('Page 4');
    await app.publish();

    expect(await db.providerProduct.count({ where: { active: false } })).toBe(0);
    expect(await inStock(...skus)).toEqual([true, true, true, true]);
    expect(app.shopee.stockPushes).toEqual([]);
  });

  it('is left alone when the provider lists no product at all', async () => {
    const app = await start();
    provider.products = [];

    await expect(app.syncProducts()).rejects.toThrow('The provider listed no product');

    expect(await db.providerProduct.count({ where: { active: false } })).toBe(0);
  });

  it('keeps a SKU when the provider replaces its product with an equal one', async () => {
    const app = await start();
    await app.publish();
    const old = provider.products.find((p) => p.productCode === shortTrip.oneGb2Days)!;
    provider.products = [
      ...provider.products.filter((p) => p !== old),
      { ...old, productCode: 'NEW-CN-1GB-2D', netPriceUsd: new Decimal('1.70') }, // RM 10.20, +3.7%
    ];

    await app.syncProducts();
    await app.publish();

    expect(await variation('SP1-CN-DAY-1GB-02D')).toMatchObject({ productCode: 'NEW-CN-1GB-2D', publishedInStock: true });
    expect(await published('SP1-CN-DAY-1GB-02D', 'WEB-CN-DAY-1GB-02D')).toEqual(['10.20', '10.20']);
    expect(await db.listingVariation.count({ where: { listing: { shop: { code: 'SP1' } } } })).toBe(4);

    // The old product comes back: its option is sold already.
    provider.products.push(old);
    await app.syncProducts();
    expect(await variation('SP1-CN-DAY-1GB-02D')).toMatchObject({ productCode: 'NEW-CN-1GB-2D' });
  });

  it('lists a new product even when its listing is paused, so that other shops get it too', async () => {
    const app = await start();
    await app.publish();
    await app.pricing.setOverride((await variation('SP1-CN-DAY-3GB-03D')).id, '46.20'); // exactly 7 x RM 6.60
    const [twoGb] = (await catalogueOf(db)).filter((p) => p.productCode === shortTrip.oneGb1Day);
    provider.products.push({ ...twoGb!, productCode: 'NEW-CN-2GB-1D', quotaGb: 2, netPriceUsd: new Decimal('1.00') }); // RM 6.00

    await app.syncProducts();
    await app.publish();

    expect(await db.listingVariation.count({ where: { productCode: 'NEW-CN-2GB-1D' } })).toBe(4);
    expect((await app.issues()).filter((i) => i.kind === 'paused').map((i) => i.shopCode)).toEqual(['SP1']);
  });
});

describe('prices pushed at the same time', () => {
  const SKU = 'SP1-CN-DAY-1GB-03D';

  /**
   * The platform takes the first push of this listing to SP1 at once, but its answer waits until
   * released: the push is still in flight for us. Every push is logged, with when it was answered.
   */
  function holdFirstPush(shopee: InMemoryMarketplace) {
    const push = shopee.pushPrices.bind(shopee);
    const log: string[] = [];
    const arrived = signal();
    const answer = signal();
    let held = false;
    shopee.pushPrices = async (shop, listing, prices) => {
      await push(shop, listing, prices);
      if (shop.code !== 'SP1' || listing.code !== LISTING) return;
      const price = prices.find((p) => p.sku === SKU)!.priceMyr.toFixed(2);
      log.push(`sent ${price}`);
      if (!held) {
        held = true;
        arrived.release();
        await answer.reached;
      }
      log.push(`answered ${price}`);
    };
    return { reached: arrived.reached, release: answer.release, log };
  }

  /** The price SP1's buyers see now: the last one the platform took. */
  const onPlatform = (shopee: InMemoryMarketplace) =>
    pushes(shopee, 'SP1').flatMap((p) => p.prices.filter(([sku]) => sku === SKU).map(([, price]) => price)).at(-1);

  // Two instances of the system side by side, which it does not run (README, "With more time"): fails until several processes are supported.
  it.fails.each([
    ['a second price', '18.00', '18.00'],
    ['withdrawal to the default', null, '14.88'],
  ])('two price publishers: %s while the first success is outstanding', async (_, second, target) => {
    const a = await start();
    const b = await startFlow(provider, a.fakes);
    await a.publish();
    const { id, listingId } = await variation(SKU);
    const admin = await logIn(a.app);
    const snapshot = async () => {
      const { body } = await admin.get(`listings/${listingId}`).expect(200);
      const option = (body as ListingDetail).options.find((o) => o.variationId === id)!;
      const [local] = await published(SKU);
      return { target: option.targetMyr, override: option.overrideMyr, local, platform: onPlatform(a.shopee) };
    };
    const held = holdFirstPush(a.shopee);
    const first = a.pricing.setOverride(id, '16.00');
    const expected = { target, override: second, local: target, platform: target };
    try {
      await Promise.race([held.reached, first]);
      expect(await snapshot()).toEqual({ target: '16.00', override: '16.00', local: '14.88', platform: '16.00' });
      await b.app.get(PricingAdmin).setOverride(id, second);
      expect.soft(await snapshot(), 'B completed, A still outstanding').toEqual(expected);
      if (second) expect(held.log).toEqual(['sent 16.00', 'sent 18.00', 'answered 18.00']);
    } finally {
      held.release();
      await first;
    }
    const afterBoth = await snapshot();
    const beforeSync = [...held.log];
    await a.publish();
    expect(await snapshot(), 'after one background sync').toEqual(expected);
    const neededSync = afterBoth.local !== target || afterBoth.platform !== target;
    expect(held.log.slice(beforeSync.length)).toEqual(neededSync ? [`sent ${target}`, `answered ${target}`] : []);
    expect(afterBoth, `before sync: ${beforeSync.join(', ')}`).toEqual(expected);
  });

  /** Observe the real queue entry after the admin commits the target. */
  async function queueOverride(app: Awaited<ReturnType<typeof start>>, id: string, priceMyr: string | null) {
    const publisher = app.app.get(PricePublisher);
    const publish = publisher.publishPrices.bind(publisher);
    const queued = signal();
    const observation = vi.spyOn(publisher, 'publishPrices').mockImplementationOnce((...args) => {
      const turn = publish(...args);
      queued.release();
      return turn;
    });
    const call = app.pricing.setOverride(id, priceMyr);
    try {
      await Promise.race([queued.reached, call]);
      expect(observation).toHaveBeenCalledOnce();
      expect((await variation(SKU)).priceOverrideMyr?.toFixed(2) ?? null).toBe(priceMyr);
    } finally {
      observation.mockRestore();
    }
    return { call };
  }

  it.each([
    ['a second price', '18.00', '18.00'],
    ['going back to the default', null, '14.88'],
  ])('end at the later one when an admin sets %s while the earlier push is unanswered', async (_, second, expected) => {
    const app = await start();
    await app.publish();
    const { id } = await variation(SKU);
    const held = holdFirstPush(app.shopee);

    const first = app.pricing.setOverride(id, '16.00');
    await held.reached;
    const { call: later } = await queueOverride(app, id, second);
    expect(held.log).toEqual(['sent 16.00']); // the later push waits for the earlier answer
    held.release();
    await Promise.all([first, later]);

    expect(held.log).toEqual(['sent 16.00', 'answered 16.00', `sent ${expected}`, `answered ${expected}`]);
    expect([await published(SKU), onPlatform(app.shopee)]).toEqual([[expected], expected]);
    await app.publish(); // nothing left to send
    expect(held.log).toHaveLength(4);
    expect([await published(SKU), onPlatform(app.shopee)]).toEqual([[expected], expected]);
  });

  it("end at the admin's price when it is set while the publish job's push is unanswered", async () => {
    const app = await start();
    const { id } = await variation(SKU);
    const held = holdFirstPush(app.shopee);

    const job = app.publish();
    await held.reached;
    const { call: admin } = await queueOverride(app, id, '16.00');
    expect(held.log).toEqual(['sent 14.88']);
    held.release();
    await Promise.all([job, admin]);

    expect(held.log).toEqual(['sent 14.88', 'answered 14.88', 'sent 16.00', 'answered 16.00']);
    expect([await published(SKU), onPlatform(app.shopee)]).toEqual([['16.00'], '16.00']);
    await app.publish(); // nothing left to send
    expect(held.log).toHaveLength(4);
  });

  it('publish an approved price only if it is still the one the admin saw when the listing gets its turn', async () => {
    const app = await start();
    await app.publish();
    providerSells({ [shortTrip.oneGb2Days]: '2.10' }); // RM 12.60, +28.05% on RM 9.84: waits for an admin
    await app.syncProducts();
    await app.publish();
    const twoDays = await variation('SP1-CN-DAY-1GB-02D');
    const held = holdFirstPush(app.shopee);

    const first = app.pricing.setOverride((await variation(SKU)).id, '16.00');
    await held.reached;
    const publisher = app.app.get(PricePublisher);
    const publish = publisher.publishPrices.bind(publisher);
    const queued = signal();
    vi.spyOn(publisher, 'publishPrices').mockImplementationOnce((...args) => {
      const turn = publish(...args);
      queued.release();
      return turn;
    });
    const approval = app.pricing.approve([{ variationId: twoDays.id, priceMyr: '12.60' }]);
    await Promise.race([queued.reached, approval]); // checked by approve, then queued behind the held push
    providerSells({ [shortTrip.oneGb2Days]: '3.00' }); // RM 18.00 while the approval waits its turn
    await app.syncProducts();
    held.release();
    await first;

    await expect(approval).rejects.toThrow('The price of SP1-CN-DAY-1GB-02D has changed again: look at it first');
    expect(await published('SP1-CN-DAY-1GB-02D')).toEqual(['9.84']);
    expect(pushes(app.shopee, 'SP1').at(-1)!.prices[1]).toEqual(['SP1-CN-DAY-1GB-02D', '9.84']);
    expect((await app.issues()).find((i) => i.kind === 'needs-approval' && i.sku === 'SP1-CN-DAY-1GB-02D')?.detail).toBe(
      'RM 9.84 → RM 18.00 (+82.93%)',
    );
  });

  it('keep the price when the default one an admin went back to changes before the listing gets its turn', async () => {
    const app = await start();
    await app.publish();
    const { id } = await variation(SKU);
    const held = holdFirstPush(app.shopee);

    const first = app.pricing.setOverride(id, '17.00');
    await held.reached;
    const { call: toDefault } = await queueOverride(app, id, null); // RM 14.88, as the admin saw it
    providerSells({ [shortTrip.oneGb3Days]: '3.50' }); // RM 21.00 while it waits its turn
    await app.syncProducts();
    held.release();
    await first;

    await expect(toDefault).rejects.toThrow('It keeps its price, as the default one could not be published: it has changed again, look at it first');
    expect(held.log).toEqual(['sent 17.00', 'answered 17.00']);
    expect([await published(SKU), onPlatform(app.shopee)]).toEqual([['17.00'], '17.00']);
    expect((await variation(SKU)).priceOverrideMyr?.toFixed(2)).toBe('17.00');
    expect((await app.issues()).filter((i) => i.kind === 'needs-approval' && i.sku === SKU)).toEqual([]);
  });

  it("keep another admin's price when going back to the default fails while it waits its turn", async () => {
    const app = await start();
    await app.publish();
    const { id } = await variation(SKU);
    await app.pricing.setOverride(id, '16.00');
    const held = holdFirstPush(app.shopee);
    const push = app.shopee.pushPrices.bind(app.shopee);
    let sent = 0;
    app.shopee.pushPrices = async (shop, listing, prices) => {
      if (shop.code === 'SP1' && listing.code === LISTING && ++sent === 2) throw new Error('Rate limited');
      return push(shop, listing, prices);
    };

    const first = app.pricing.setOverride(id, '17.00');
    await held.reached;
    const { call: toDefault } = await queueOverride(app, id, null);
    const { call: other } = await queueOverride(app, id, '18.00');
    held.release();
    await first;
    await expect(toDefault).rejects.toThrow(PriceRefused);
    await other;

    expect((await variation(SKU)).priceOverrideMyr?.toFixed(2)).toBe('18.00');
    expect([await published(SKU), onPlatform(app.shopee)]).toEqual([['18.00'], '18.00']);
  });
});
