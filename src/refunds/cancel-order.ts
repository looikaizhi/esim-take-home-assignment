import type { Prisma } from '../generated/prisma/client.js';
import { Decimal } from '../shared/money.js';
import { active } from './card-refund.js';
import { paidPerCard } from './paid-per-card.js';
import { stopCard } from './stop-card.js';

/**
 * A channel cancelled this order, so the buyer gets all of it back: its cards without a refund are
 * refunded, as the refund CANCEL, and requests still open are approved. An order that was never
 * paid has no cards, and so no refund. Call it under the order lock.
 */
export async function cancelOrder(tx: Prisma.TransactionClient, orderId: string, now: Date): Promise<void> {
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    include: {
      items: { include: { units: { include: { refundItems: { where: active } } } } },
      refundCases: { where: { status: 'REQUESTED' } },
    },
  });
  const cards = order.items.flatMap((item) => item.units);
  const approved: string[] = [];

  for (const { id } of order.refundCases) {
    const decided = await tx.refundCase.updateMany({
      where: { id, status: 'REQUESTED' },
      data: { status: 'APPROVED', decidedAt: now },
    });
    if (decided.count > 0) approved.push(id);
  }
  const free = cards.filter((card) => card.refundItems.length === 0);
  if (free.length > 0) {
    const cancel = await tx.refundCase.create({
      data: {
        orderId,
        externalRefundId: 'CANCEL',
        status: 'APPROVED',
        requestedAt: now,
        decidedAt: now,
        items: { create: free.map(({ id }) => ({ esimUnitId: id, activeUnitId: id })) },
      },
    });
    approved.push(cancel.id);
  }
  // Every card is refunded, so there is no choice left about which.
  await tx.refundItem.updateMany({
    where: { refundCase: { orderId }, ...active, pickedAt: null },
    data: { pickedAt: now },
  });

  const paid = paidPerCard(order);
  for (const id of approved) {
    const items = await tx.refundItem.findMany({ where: { refundCaseId: id, ...active } });
    let total = new Decimal(0);
    for (const item of items) {
      const amount = paid.get(item.esimUnitId)!;
      total = total.plus(amount);
      await tx.refundItem.update({ where: { id: item.id }, data: { buyerRefundMyr: amount } });
    }
    await tx.refundCase.update({ where: { id }, data: { buyerRefundMyr: total } });
  }
  for (const card of cards) await stopCard(tx, card.id);
}
