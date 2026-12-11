import type { Prisma } from '../generated/prisma/client.js';
import { planName } from './listing-text.js';

/** The plan each of these products is, as a buyer reads it, by product code. */
export async function planNames(tx: Prisma.TransactionClient, productCodes: (string | null)[]): Promise<Map<string, string>> {
  const codes = productCodes.filter((code) => code !== null);
  const products = await tx.providerProduct.findMany({ where: { productCode: { in: codes } } });
  return new Map(products.map((product) => [product.productCode, planName(product)]));
}
