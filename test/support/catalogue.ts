import { readFileSync } from 'node:fs';
import { seedCatalogue } from '../../prisma/seed-catalogue.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import type { ProviderProductData } from '../../src/provider/product-list.js';
import { testPricing } from './app.js';

/** Four China products from the assignment's catalogue, with their USD cost. */
export const china = {
  dayPass1Gb3Days: 'A-0047-ES-AU-K7-MQ-D-3D/60D-1GB', // 2.48, website SKU WEB-CN-DAY-1GB-03D
  dayPass1Gb4Days: 'A-0047-ES-AU-K7-MQ-D-4D/60D-1GB', // 2.88, WEB-CN-DAY-1GB-04D
  unlimited4Days: 'A-0047-ES-AU-K7-MQ-D-4D/60D-unlimited', // 12.18, WEB-CN-DAY-UNL-04D
  dataPlan5Gb3Days: 'A-0047-ES-AU-MQ-T-K7-3D/60D-5GB', // 4.64, WEB-CN-DATA-5GB-03D
};

/** Four China day passes that share Shopee's 1–3 day listing, CN-DAY-1-3GB-01-03D. */
export const shortTrip = {
  oneGb1Day: 'A-0047-ES-AU-K7-MQ-D-1D/60D-1GB', // 1.10 → RM 6.60
  oneGb2Days: 'A-0047-ES-AU-K7-MQ-D-2D/60D-1GB', // 1.64 → RM 9.84
  oneGb3Days: 'A-0047-ES-AU-K7-MQ-D-3D/60D-1GB', // 2.48 → RM 14.88
  threeGb3Days: 'A-0047-ES-AU-K7-MQ-D-3D/60D-3GB', // 4.94 → RM 29.64
};

/** Seeds these products of the assignment's catalogue, every shop, and their listings. */
export async function seedProducts(db: PrismaClient, codes: string[]): Promise<void> {
  const all = JSON.parse(readFileSync('data/provider-products.json', 'utf8'));
  const list = all.data.list.filter((product: { productCode: string }) => codes.includes(product.productCode));
  await seedCatalogue(db, { ...all, data: { total: list.length, list } }, testPricing);
}

export const seedChina = (db: PrismaClient) => seedProducts(db, Object.values(china));

/** The products in the database, as the provider's product list would give them. */
export async function catalogueOf(db: PrismaClient): Promise<ProviderProductData[]> {
  const products = await db.providerProduct.findMany({ orderBy: { productCode: 'asc' } });
  return products.map(({ active: _, raw, ...product }) => ({ ...product, raw: raw as ProviderProductData['raw'] }));
}
