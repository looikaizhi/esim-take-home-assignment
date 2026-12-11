import type { Prisma } from '../generated/prisma/client.js';
import { active } from './card-refund.js';

/** The cards of these refund items have no refund any more, and go on as before. Call it under the order lock. */
export async function releaseCards(
  tx: Prisma.TransactionClient,
  items: Prisma.RefundItemWhereInput,
  now: Date,
): Promise<void> {
  // A purchase whose result is unknown was only looked up meanwhile. If that used up its tries,
  // it starts over, with the same key; tries of 1 still says that it was sent.
  await tx.providerOrder.updateMany({
    where: {
      status: 'PENDING',
      tries: { gt: 0 },
      nextRunAt: null,
      esimUnit: { refundItems: { some: { AND: [items, active] } } },
    },
    data: { tries: 1, nextRunAt: now },
  });
  await tx.refundItem.updateMany({ where: items, data: { activeUnitId: null } });
}
