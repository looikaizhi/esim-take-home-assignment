import type { Prisma } from '../generated/prisma/client.js';

/**
 * A card whose refund is approved stops: not bought, so it is cancelled; bought, so it is never
 * delivered or shown again. One being bought stays as it is: what the provider answers decides it.
 * Call it under the order lock.
 */
export async function stopCard(tx: Prisma.TransactionClient, cardId: string): Promise<void> {
  const cancelled = await tx.esimUnit.updateMany({
    where: { id: cardId, status: { in: ['QUEUED', 'FAILED'] } },
    data: { status: 'CANCELLED' },
  });
  if (cancelled.count > 0) {
    await tx.providerOrder.updateMany({
      where: { esimUnitId: cardId, status: 'PENDING', tries: 0 },
      data: { status: 'CANCELLED', activeUnitId: null, nextRunAt: null },
    });
    return;
  }
  await tx.esimUnit.updateMany({
    where: { id: cardId, status: { in: ['ISSUED', 'DELIVERED'] } },
    data: { status: 'REFUNDED' },
  });
}
