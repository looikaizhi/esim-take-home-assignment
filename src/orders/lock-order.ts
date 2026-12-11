import type { Prisma } from '../generated/prisma/client.js';

/**
 * Takes the order lock: every transaction that moves a card, or opens or decides a refund, takes
 * it first, so that they see each other's changes.
 */
export async function lockOrder(tx: Prisma.TransactionClient, orderId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
}
