import { readFileSync } from 'node:fs';
import { seedCatalogue } from '../../prisma/seed-catalogue.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { testPricing } from './app.js';

/** Four China products from the assignment's catalogue, with their USD cost. */
export const china = {
  dayPass1Gb3Days: 'A-0047-ES-AU-K7-MQ-D-3D/60D-1GB', // 2.48, website SKU WEB-CN-DAY-1GB-03D
  dayPass1Gb4Days: 'A-0047-ES-AU-K7-MQ-D-4D/60D-1GB', // 2.88, WEB-CN-DAY-1GB-04D
  unlimited4Days: 'A-0047-ES-AU-K7-MQ-D-4D/60D-unlimited', // 12.18, WEB-CN-DAY-UNL-04D
  dataPlan5Gb3Days: 'A-0047-ES-AU-MQ-T-K7-3D/60D-5GB', // 4.64, WEB-CN-DATA-5GB-03D
};

/** Seeds those four products, every shop, and their listings. */
export async function seedChina(db: PrismaClient): Promise<void> {
  const all = JSON.parse(readFileSync('data/provider-products.json', 'utf8'));
  const codes: string[] = Object.values(china);
  const list = all.data.list.filter((product: { productCode: string }) => codes.includes(product.productCode));
  await seedCatalogue(db, { ...all, data: { total: list.length, list } }, testPricing);
}
