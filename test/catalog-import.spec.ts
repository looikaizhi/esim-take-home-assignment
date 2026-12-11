import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { importProducts } from '../src/catalog/import-products.js';
import { parseProductList } from '../src/provider/product-list.js';
import { useTestDatabase } from './support/database.js';

const db = useTestDatabase();

// The assignment's catalogue, and one product of each kind from it.
const catalogue = JSON.parse(readFileSync('data/provider-products.json', 'utf8'));
const dayPass = {
  productCode: 'A-0136-ES-AU-ab2-D-13D/60D-1GB',
  productName: '[eSIM] Hong Kong & Macau 1GB/Day 13 Days (60-Day Validity)',
  productType: 'DAILY_PACK',
  countryCodeList: ['HK', 'MO'],
  netPrice: 6.72,
  usagePeriod: 13,
  validityPeriod: 60,
  dataLimited: 'N',
  highSpeed: '1GB',
  ruleDesc: '1GB high-speed data per day, then reduced speed',
  activeType: 'AUTO_ACTIVATE',
};
const dataPlan = {
  ...dayPass,
  productCode: 'A-0047-ES-AU-MQ-T-K7-3D/60D-5GB',
  productName: '[eSIM] China 5GB/3 Days (60-Day Validity)',
  productType: 'DATA_PACK',
  countryCodeList: ['CN'],
  netPrice: 4.64,
  usagePeriod: 3,
  dataLimited: 'Y',
  dataTotal: 5,
  dataUnit: 'GB',
  highSpeed: undefined,
};
const response = (...list: unknown[]) =>
  JSON.parse(JSON.stringify({ code: '0000', msg: 'success', data: { total: list.length, list } }));
const stored = (productCode: string) => db.providerProduct.findUniqueOrThrow({ where: { productCode } });

describe('catalogue import', () => {
  it('stores all 570 products, and still 570 when run again', async () => {
    await importProducts(db, parseProductList(catalogue));
    expect(await db.providerProduct.count()).toBe(570);

    await importProducts(db, parseProductList(catalogue));
    expect(await db.providerProduct.count()).toBe(570);
  });

  it('stores the catalogue by destination and type', async () => {
    await importProducts(db, parseProductList(catalogue));
    const groups = await db.providerProduct.groupBy({ by: ['destination', 'productType'], _count: true });
    const counts = Object.fromEntries(groups.map((g) => [`${g.destination} ${g.productType}`, g._count]));
    expect(counts).toEqual({
      'CN DAILY_PACK': 60,
      'CN DATA_PACK': 42,
      'TH DAILY_PACK': 60,
      'TH DATA_PACK': 42,
      'SG DAILY_PACK': 60,
      'SG DATA_PACK': 42,
      'VN DAILY_PACK': 60,
      'VN DATA_PACK': 42,
      'HK-MO DAILY_PACK': 120,
      'HK-MO DATA_PACK': 42,
    });
    // Unlimited, in every destination but Hong Kong & Macau, which sells 100GB a day instead.
    expect(await db.providerProduct.count({ where: { quotaGb: null } })).toBe(60);
    expect(await db.providerProduct.count({ where: { quotaGb: 100, destination: 'HK-MO' } })).toBe(30);
  });

  it('stores a day pass with its daily allowance', async () => {
    await importProducts(db, parseProductList(response(dayPass)));
    const { netPriceUsd, ...product } = await stored(dayPass.productCode);
    expect(product).toEqual({
      productCode: 'A-0136-ES-AU-ab2-D-13D/60D-1GB',
      name: '[eSIM] Hong Kong & Macau 1GB/Day 13 Days (60-Day Validity)',
      productType: 'DAILY_PACK',
      destination: 'HK-MO',
      quotaGb: 1,
      usageDays: 13,
      validityDays: 60,
      active: true,
      raw: dayPass,
    });
    expect(netPriceUsd.toFixed(2)).toBe('6.72');
  });

  it('stores a data plan with its total allowance', async () => {
    await importProducts(db, parseProductList(response(dataPlan)));
    expect(await stored(dataPlan.productCode)).toMatchObject({
      productType: 'DATA_PACK',
      destination: 'CN',
      quotaGb: 5,
      usageDays: 3,
    });
  });

  it('stores a day pass without an allowance as unlimited', async () => {
    await importProducts(db, parseProductList(response({ ...dayPass, highSpeed: undefined })));
    expect((await stored(dayPass.productCode)).quotaGb).toBeNull();
  });

  it('leaves a product that is already there as it is', async () => {
    await importProducts(db, parseProductList(response(dayPass)));
    await db.providerProduct.updateMany({ data: { active: false, netPriceUsd: '7.10' } });

    await importProducts(db, parseProductList(response(dayPass, dataPlan)));

    const product = await stored(dayPass.productCode);
    expect(product.active).toBe(false);
    expect(product.netPriceUsd.toFixed(2)).toBe('7.10');
    expect(await db.providerProduct.count()).toBe(2);
  });

  it.each([
    ['a cost with more than 2 decimal places', { netPrice: 6.721 }, /more than 2 decimal places/],
    ['a cost of zero', { netPrice: 0 }, /netPrice/],
    ['a negative cost', { netPrice: -6.72 }, /netPrice/],
    ['a missing cost', { netPrice: undefined }, /netPrice/],
    ['an allowance that is not in whole GB', { highSpeed: '500MB' }, /highSpeed/],
    ['a type we do not know', { productType: 'VOICE' }, /productType/],
    ['no country', { countryCodeList: [] }, /countryCodeList/],
  ])('rejects %s, naming the product', (_, change, problem) => {
    const parse = () => parseProductList(response(dataPlan, { ...dayPass, ...change }));
    expect(parse).toThrow(problem);
    expect(parse).toThrow(dayPass.productCode);
  });

  it.each([
    ['no total allowance', { dataTotal: undefined }, /dataTotal/],
    ['an allowance in another unit', { dataUnit: 'MB' }, /dataUnit/],
  ])('rejects a data plan with %s', (_, change, problem) => {
    expect(() => parseProductList(response({ ...dataPlan, ...change }))).toThrow(problem);
  });

  it('rejects an error response, and a list shorter than its total', () => {
    expect(() => parseProductList({ code: '2000', msg: 'Service unavailable' })).toThrow('2000: Service unavailable');
    expect(() => parseProductList({ code: '0000', msg: 'success', data: { total: 2, list: [dayPass] } })).toThrow('1 of 2');
  });
});
