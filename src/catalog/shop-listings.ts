import type { Prisma } from '../generated/prisma/client.js';
import { destinationRank } from './listing-text.js';

const withOptions = {
  variations: {
    include: { product: true },
    orderBy: [{ product: { quotaGb: { sort: 'asc', nulls: 'last' } } }, { daysOption: 'asc' }],
  },
} satisfies Prisma.ListingInclude;

export type ShopListing = Prisma.ListingGetPayload<{ include: typeof withOptions }>;

/** A shop's listings with their options and products, in the order buyers see them. */
export async function readShopListings(db: Prisma.TransactionClient, shopId: string): Promise<ShopListing[]> {
  const listings = await db.listing.findMany({ where: { shopId }, include: withOptions });
  return listings.sort((a, b) => compare(sortKey(a.variations), sortKey(b.variations)));
}

type Option = ShopListing['variations'][number];

/** Destination, then day passes before data plans, then data, then days. */
function sortKey(options: Option[]): number[] {
  const products = options.map((option) => option.product);
  const [first] = products;
  if (!first) return [];
  return [
    destinationRank(first.destination),
    first.productType === 'DAILY_PACK' ? 0 : 1,
    Math.min(...products.map((product) => product.quotaGb ?? Infinity)),
    Math.min(...products.map((product) => product.usageDays)),
  ];
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const [x, y] = [a[i] ?? 0, b[i] ?? 0]; // compared, not subtracted: Infinity - Infinity is NaN
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}
