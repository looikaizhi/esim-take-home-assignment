import type { Prisma, RefundStatus } from '../generated/prisma/client.js';

/**
 * The refund a card has now: REQUESTED holds the card, APPROVED stops it, null leaves it alone.
 * Read it under the order lock before moving a card.
 */
export async function cardRefund(tx: Prisma.TransactionClient, cardId: string): Promise<RefundStatus | null> {
  const item = await tx.refundItem.findUnique({ where: { activeUnitId: cardId }, include: { refundCase: true } });
  return item?.refundCase.status ?? null;
}

/** Cards that are neither held nor stopped. */
export const noRefund = { refundItems: { none: { activeUnitId: { not: null } } } } satisfies Prisma.EsimUnitWhereInput;
