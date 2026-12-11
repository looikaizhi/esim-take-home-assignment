import { importProducts } from '../src/catalog/import-products.js';
import { groupingRules } from '../src/catalog/grouping-rules.js';
import { syncListings } from '../src/catalog/sync-listings.js';
import type { Channel, PrismaClient } from '../src/generated/prisma/client.js';
import type { Pricing } from '../src/pricing/target-price.js';
import { parseProductList } from '../src/provider/product-list.js';

export const shops: { code: string; channel: Channel; name: string }[] = [
  { code: 'WEB', channel: 'WEBSITE', name: 'Website' },
  { code: 'SP1', channel: 'SHOPEE', name: 'Shopee MY shop 1' },
  { code: 'SP2', channel: 'SHOPEE', name: 'Shopee MY shop 2' },
  { code: 'LZ1', channel: 'LAZADA', name: 'Lazada MY shop' },
];

/** Products, shops, and every shop's listings: all the shops, or, when one breaks a rule, none. */
export async function seedCatalogue(db: PrismaClient, catalogue: unknown, pricing: Pricing): Promise<void> {
  await importProducts(db, parseProductList(catalogue));
  await db.$transaction(
    async (tx) => {
      for (const shop of shops) {
        await tx.shop.upsert({ where: { code: shop.code }, create: shop, update: {} });
        await syncListings(tx, shop.code, groupingRules[shop.channel], pricing);
      }
    },
    { timeout: 60_000 },
  );
}
