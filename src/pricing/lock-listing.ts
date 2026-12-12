import type { Prisma } from '../generated/prisma/client.js';

/** Takes a listing's lock: a price an admin sets is checked against its others, and saved, holding it. */
export async function lockListing(tx: Prisma.TransactionClient, listingId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM "Listing" WHERE "id" = ${listingId} FOR UPDATE`;
}
