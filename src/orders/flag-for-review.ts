import type { Prisma } from '../generated/prisma/client.js';

/** Something about an order that an admin must look at, unless they have already. The first note stays. */
export async function flagForReview(tx: Prisma.TransactionClient, orderId: string, note: string): Promise<void> {
  await tx.order.updateMany({ where: { id: orderId, reviewNote: null, NOT: { reviewedNotes: { has: note } } }, data: { reviewNote: note } });
}

/** An admin has looked at what the order's note says. */
export async function markReviewed(tx: Prisma.TransactionClient, orderId: string): Promise<void> {
  const { reviewNote } = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
  if (reviewNote === null) return;
  await tx.order.updateMany({
    where: { id: orderId, reviewNote },
    data: { reviewNote: null, reviewedNotes: { push: reviewNote } },
  });
}
