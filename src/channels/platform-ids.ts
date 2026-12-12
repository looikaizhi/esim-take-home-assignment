import type { Listing } from '../generated/prisma/client.js';
import type { Database } from '../shared/database.js';

/**
 * Forgets a platform's ids of a listing and its options, after the platform refused a change to
 * them: the seller may have deleted the listing and created it again, under new ids. They are
 * found again by SKU before the next try.
 */
export async function forgetPlatformIds(database: Database, listing: Listing): Promise<void> {
  await database.$transaction([
    database.listing.update({ where: { id: listing.id }, data: { externalItemId: null } }),
    database.listingVariation.updateMany({ where: { listingId: listing.id }, data: { externalSkuId: null } }),
  ]);
}
