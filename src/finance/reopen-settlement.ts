import type { Prisma } from '../generated/prisma/client.js';

/**
 * The channel's money for this order changes, after a refund or a cancellation: what we read of it
 * before is not final, and is read again.
 */
export async function reopenSettlement(tx: Prisma.TransactionClient, orderId: string): Promise<void> {
  await tx.order.update({ where: { id: orderId }, data: { settledAt: null } });
}
