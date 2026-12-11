import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { seedCatalogue } from '../prisma/seed-catalogue.js';
import { groupingRules, type ChannelRules } from '../src/catalog/grouping-rules.js';
import { syncListings } from '../src/catalog/sync-listings.js';
import { useTestDatabase } from './support/database.js';
import { testPricing } from './support/app.js';

const db = useTestDatabase();
const catalogue = JSON.parse(readFileSync('data/provider-products.json', 'utf8'));

async function listings(shopCode: string) {
  const rows = await db.listing.findMany({
    where: { shop: { code: shopCode } },
    include: { variations: true },
  });
  const ascii = <T>(key: (row: T) => string) => (a: T, b: T) => (key(a) < key(b) ? -1 : 1);
  return rows.sort(ascii((l) => l.code)).map((listing) => ({
    code: listing.code,
    title: listing.title,
    options: listing.variations.sort(ascii((v) => v.sku)).map((v) => ({
      sku: v.sku,
      data: v.dataOption,
      days: v.daysOption,
      product: v.productCode,
      published: v.publishedPriceMyr?.toFixed(2) ?? null,
    })),
  }));
}
const listing = async (shopCode: string, code: string) =>
  (await listings(shopCode)).find((l) => l.code === code)!;
const codes = async (shopCode: string, prefix: string) =>
  (await listings(shopCode)).filter((l) => l.code.startsWith(prefix)).map((l) => [l.code, l.options.length]);

/** A China 1GB/Day day pass the provider does not sell yet. */
async function addChinaDayPass(days: number) {
  const productCode = `NEW-CN-1GB-${days}D`;
  await db.providerProduct.create({
    data: {
      productCode,
      name: `[eSIM] China 1GB/Day ${days} Days (60-Day Validity)`,
      productType: 'DAILY_PACK',
      destination: 'CN',
      quotaGb: 1,
      usageDays: days,
      validityDays: 60,
      netPriceUsd: '10.00',
      raw: {},
    },
  });
  return productCode;
}

const shopee = (change: Partial<ChannelRules> = {}) => ({ ...groupingRules.SHOPEE, ...change });
const sync = (shopCode: string, rules: ChannelRules) =>
  db.$transaction((tx) => syncListings(tx, shopCode, rules, testPricing));

describe('listing grouping', () => {
  it('lists every product once in every shop: 36 listings on Shopee, 16 on Lazada, 10 on the website', async () => {
    await seedCatalogue(db, catalogue, testPricing);

    for (const [shop, count] of [['SP1', 36], ['SP2', 36], ['LZ1', 16], ['WEB', 10]] as const) {
      const options = (await listings(shop)).flatMap((l) => l.options);
      expect((await listings(shop)).length, shop).toBe(count);
      expect(options.length, shop).toBe(570);
      expect(new Set(options.map((o) => o.product)).size, shop).toBe(570);
    }
  });

  it('splits Shopee day passes by days, and data plans by data', async () => {
    await seedCatalogue(db, catalogue, testPricing);

    expect(await codes('SP1', 'CN-')).toEqual([
      ['CN-DATA-1-9GB-01-30D', 18],
      ['CN-DATA-10-50GB-01-30D', 24],
      ['CN-DAY-1-3GB-01-03D', 9],
      ['CN-DAY-1-3GB-04-10D', 21],
      ['CN-DAY-1-3GB-11-30D', 15],
      ['CN-DAY-UNL-01-07D', 7],
      ['CN-DAY-UNL-08-30D', 8],
    ]);
    // Hong Kong & Macau sells every day from 1 to 30, so its last band is split once more.
    expect(await codes('SP1', 'HK-MO-')).toEqual([
      ['HK-MO-DATA-1-9GB-01-30D', 18],
      ['HK-MO-DATA-10-50GB-01-30D', 24],
      ['HK-MO-DAY-1-3GB-01-03D', 9],
      ['HK-MO-DAY-1-3GB-04-10D', 21],
      ['HK-MO-DAY-1-3GB-11-20D', 30],
      ['HK-MO-DAY-1-3GB-21-30D', 30],
      ['HK-MO-DAY-100GB-01-07D', 7],
      ['HK-MO-DAY-100GB-08-30D', 23],
    ]);
  });

  it('makes Lazada listings as large as its limit allows, and one website listing per destination and type', async () => {
    await seedCatalogue(db, catalogue, testPricing);

    expect(await codes('LZ1', 'CN-')).toEqual([
      ['CN-DATA-1-50GB-01-30D', 42],
      ['CN-DAY-1-3GB-01-30D', 45],
      ['CN-DAY-UNL-01-30D', 15],
    ]);
    expect(await codes('LZ1', 'HK-MO-')).toEqual([
      ['HK-MO-DATA-1-50GB-01-30D', 42],
      ['HK-MO-DAY-1-3GB-01-15D', 45],
      ['HK-MO-DAY-1-3GB-16-30D', 45],
      ['HK-MO-DAY-100GB-01-30D', 30],
    ]);
    expect(await codes('WEB', '')).toEqual([
      ['CN-DATA', 42],
      ['CN-DAY', 60],
      ['HK-MO-DATA', 42],
      ['HK-MO-DAY', 120],
      ['SG-DATA', 42],
      ['SG-DAY', 60],
      ['TH-DATA', 42],
      ['TH-DAY', 60],
      ['VN-DATA', 42],
      ['VN-DAY', 60],
    ]);
  });

  it('titles a listing by what it sells, with eSIM in it', async () => {
    await seedCatalogue(db, catalogue, testPricing);
    const title = async (shop: string, code: string) => (await listing(shop, code)).title;

    expect(await title('SP1', 'CN-DAY-1-3GB-04-10D')).toBe('China eSIM Daily 1/2/3GB · 4–10 Days');
    expect(await title('SP1', 'CN-DAY-1-3GB-11-30D')).toBe('China eSIM Daily 1/2/3GB · 12–30 Days');
    expect(await title('SP1', 'CN-DAY-UNL-01-07D')).toBe('China eSIM Daily Unlimited · 1–7 Days');
    expect(await title('SP1', 'CN-DATA-1-9GB-01-30D')).toBe('China eSIM Data Plan 1–5GB · 3–30 Days');
    expect(await title('WEB', 'CN-DAY')).toBe('China eSIM Daily 1/2/3GB & Unlimited · 1–30 Days');
    expect(await title('WEB', 'HK-MO-DAY')).toBe('Hong Kong & Macau eSIM Daily 1/2/3/100GB · 1–30 Days');
  });

  it('sells the Hong Kong & Macau products coded Unlimited as 100GB a day', async () => {
    await seedCatalogue(db, catalogue, testPricing);

    const { title, options } = await listing('SP1', 'HK-MO-DAY-100GB-08-30D');
    expect(title).toBe('Hong Kong & Macau eSIM Daily 100GB · 8–30 Days');
    expect(options.find((o) => o.product === 'A-0136-ES-AU-ab2-D-18D/60D-Unlimited')).toEqual({
      sku: 'SP1-HK-MO-DAY-100GB-18D',
      data: '100GB/Day',
      days: 18,
      product: 'A-0136-ES-AU-ab2-D-18D/60D-Unlimited',
      published: null,
    });
    const hongKong = (await listings('SP1')).filter((l) => l.code.startsWith('HK-MO-'));
    expect(hongKong.flatMap((l) => l.options).filter((o) => o.data === 'Unlimited')).toEqual([]);
  });

  it('gives each shop its own SKUs, and publishes website prices at once', async () => {
    await seedCatalogue(db, catalogue, testPricing);

    const sp1 = await listing('SP1', 'HK-MO-DAY-1-3GB-11-20D');
    const sp2 = await listing('SP2', 'HK-MO-DAY-1-3GB-11-20D');
    const web = await listing('WEB', 'HK-MO-DAY');
    const product = 'A-0136-ES-AU-ab2-D-13D/60D-1GB'; // USD 6.72 x 1.5 x 4.00 = RM 40.32
    expect(sp1.options.find((o) => o.product === product)).toMatchObject({ sku: 'SP1-HK-MO-DAY-1GB-13D', published: null });
    expect(sp2.options.find((o) => o.product === product)).toMatchObject({ sku: 'SP2-HK-MO-DAY-1GB-13D', published: null });
    expect(web.options.find((o) => o.product === product)).toMatchObject({ sku: 'WEB-HK-MO-DAY-1GB-13D', published: '40.32' });
  });

  it('changes nothing when run again', async () => {
    await seedCatalogue(db, catalogue, testPricing);
    const before = await Promise.all(['SP1', 'LZ1', 'WEB'].map(listings));

    await seedCatalogue(db, catalogue, testPricing);

    expect(await Promise.all(['SP1', 'LZ1', 'WEB'].map(listings))).toEqual(before);
  });

  it('adds a new duration inside a band as one more option, and changes nothing else', async () => {
    await seedCatalogue(db, catalogue, testPricing);
    const before = await listings('SP1');
    const product = await addChinaDayPass(11);

    await sync('SP1', shopee());

    const after = await listings('SP1');
    const grown = after.find((l) => l.code === 'CN-DAY-1-3GB-11-30D')!;
    expect(grown.title).toBe('China eSIM Daily 1/2/3GB · 12–30 Days');
    expect(grown.options).toHaveLength(16);
    expect(grown.options).toContainEqual({ sku: 'SP1-CN-DAY-1GB-11D', data: '1GB/Day', days: 11, product, published: null });
    expect(after.filter((l) => l !== grown)).toEqual(before.filter((l) => l.code !== grown.code));
  });

  it('refuses a product outside every band, until a band for it becomes a new listing', async () => {
    await seedCatalogue(db, catalogue, testPricing);
    const before = await listings('SP1');
    const product = await addChinaDayPass(45);

    await expect(sync('SP1', shopee())).rejects.toThrow(
      `Product ${product} fits no listing`,
    );
    expect(await listings('SP1')).toEqual(before);

    const longStay = { type: 'DAILY_PACK', dataGb: [1, 3], days: [31, 60] } as const;
    await sync('SP1', shopee({ listings: [...groupingRules.SHOPEE.listings, longStay] }));

    expect(await listings('SP1')).toEqual(
      [...before, {
        code: 'CN-DAY-1-3GB-31-60D',
        title: 'China eSIM Daily 1GB · 45 Days',
        options: [{ sku: 'SP1-CN-DAY-1GB-45D', data: '1GB/Day', days: 45, product, published: null }],
      }].sort((a, b) => (a.code < b.code ? -1 : 1)),
    );
  });

  it('refuses a product that two bands hold', async () => {
    await seedCatalogue(db, catalogue, testPricing);
    const product = await addChinaDayPass(11);
    const overlap = { type: 'DAILY_PACK', dataGb: [1, 1], days: [11, 14] } as const;

    await expect(
      sync('SP1', shopee({ listings: [...groupingRules.SHOPEE.listings, overlap] })),
    ).rejects.toThrow(`Product ${product} fits more than one listing: CN-DAY-1-3GB-11-30D, CN-DAY-1GB-11-14D`);
  });

  it('saves nothing when a listing would break a limit, and says which listing and which limit', async () => {
    await seedCatalogue(db, catalogue, testPricing);
    await db.shop.create({ data: { code: 'SP9', channel: 'SHOPEE', name: 'Shopee test shop' } });

    const syncing = sync('SP9', shopee({ maxOptions: 20, maxPriceRatio: '5.5' }));

    await expect(syncing).rejects.toThrow('Shopee listing CN-DAY-1-3GB-04-10D has 21 options; the limit is 20');
    await expect(syncing).rejects.toThrow(
      // 122.88 / 20.52 = 5.988
      'Shopee listing CN-DAY-UNL-01-07D: its highest price, RM 122.88, is more than 5.5 × its lowest, RM 20.52',
    );
    expect(await listings('SP9')).toEqual([]);
  });

  it('saves no shop when one shop breaks a limit, so the website does not sell what Shopee refuses', async () => {
    await seedCatalogue(db, catalogue, testPricing);
    const before = await Promise.all(['WEB', 'SP1', 'SP2', 'LZ1'].map(listings));
    // RM 6.00 a day for 11 days of China Unlimited: Shopee's 8–30 day listing costs up to RM 526.56.
    await db.providerProduct.create({
      data: {
        productCode: 'NEW-CN-UNL-11D',
        name: '[eSIM] China Unlimited/Day 11 Days (60-Day Validity)',
        productType: 'DAILY_PACK',
        destination: 'CN',
        quotaGb: null,
        usageDays: 11,
        validityDays: 60,
        netPriceUsd: '1.00',
        raw: {},
      },
    });

    await expect(seedCatalogue(db, catalogue, testPricing)).rejects.toThrow(
      'Shopee listing CN-DAY-UNL-08-30D: its highest price, RM 526.56, is more than 7 × its lowest, RM 6.00',
    );
    expect(await Promise.all(['WEB', 'SP1', 'SP2', 'LZ1'].map(listings))).toEqual(before);
  });
});
