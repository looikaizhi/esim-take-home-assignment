import type { PrismaClient } from '../generated/prisma/client.js';
import type { ProviderProductData } from '../provider/product-list.js';

/** Adds the products we do not have yet. One we have may be newer than this list, so it stays as it is. */
export async function importProducts(db: PrismaClient, products: ProviderProductData[]): Promise<void> {
  await db.providerProduct.createMany({ data: products, skipDuplicates: true });
}
