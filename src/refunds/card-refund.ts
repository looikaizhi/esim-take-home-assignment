import type { Prisma } from '../generated/prisma/client.js';

/**
 * What a card's refund does to it now. "held": not bought, delivered or shown, until the refund is
 * decided and its card is certain. "stopped": never again. null: nothing.
 * Read it under the order lock before moving a card.
 */
export async function cardRefund(tx: Prisma.TransactionClient, cardId: string): Promise<'held' | 'stopped' | null> {
  const item = await tx.refundItem.findUnique({ where: { activeUnitId: cardId }, include: { refundCase: true } });
  if (!item) return null;
  return item.refundCase.status === 'APPROVED' && item.pickedAt ? 'stopped' : 'held';
}

/** The refund items that count now: those of rejected refunds do not. */
export const active = { activeUnitId: { not: null } } satisfies Prisma.RefundItemWhereInput;

/** Cards that are neither held nor stopped. */
export const noRefund = { refundItems: { none: active } } satisfies Prisma.EsimUnitWhereInput;
