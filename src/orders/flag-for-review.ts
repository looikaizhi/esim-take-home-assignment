import type { Prisma } from '../generated/prisma/client.js';

/** Something about an order that an admin must look at. The first note stays. */
export async function flagForReview(tx: Prisma.TransactionClient, orderId: string, note: string): Promise<void> {
  await tx.order.updateMany({ where: { id: orderId, reviewNote: null }, data: { reviewNote: note } });
}
