import type { Prisma, RefundCase, RefundItem } from '../generated/prisma/client.js';

/**
 * held: not bought, delivered or shown, until the refund is decided and its card is certain.
 * stopped: never again.
 */
export type RefundEffect = 'held' | 'stopped';

/**
 * What a card's refund does to it now; null when it has none.
 * Read it under the order lock before moving a card.
 */
export async function cardRefund(tx: Prisma.TransactionClient, cardId: string): Promise<RefundEffect | null> {
  const item = await tx.refundItem.findUnique({ where: { activeUnitId: cardId }, include: { refundCase: true } });
  return item && refundEffect(item);
}

/** What a refund item that counts does to its card. */
export function refundEffect(item: RefundItem & { refundCase: RefundCase }): RefundEffect {
  return item.refundCase.status === 'APPROVED' && item.pickedAt ? 'stopped' : 'held';
}

/** The refund items that count now: those of rejected refunds do not. */
export const active = { activeUnitId: { not: null } } satisfies Prisma.RefundItemWhereInput;

/** Cards that are neither held nor stopped. */
export const noRefund = { refundItems: { none: active } } satisfies Prisma.EsimUnitWhereInput;
