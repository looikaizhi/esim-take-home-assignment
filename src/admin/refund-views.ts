import type { Prisma } from '../generated/prisma/client.js';
import { cardPlanNames } from '../fulfilment/card-plan-names.js';
import { byItemId, cardLabels } from '../orders/card-labels.js';
import { active } from '../refunds/card-refund.js';
import { paidPerCard } from '../refunds/paid-per-card.js';
import type { OrderRef, RefundDetail } from './api.js';

/** What a refund is shown from. */
export const refundData = {
  items: true,
  order: {
    include: {
      shop: true,
      items: { include: { units: { include: { refundItems: { where: active } }, orderBy: { seq: 'asc' } } } },
    },
  },
} satisfies Prisma.RefundCaseInclude;

/** Refunds that need somebody: not decided yet, or approved without saying for which card. */
export const waitingForAdmin = {
  OR: [{ status: 'REQUESTED' }, { status: 'APPROVED', items: { some: { pickedAt: null } } }],
} satisfies Prisma.RefundCaseWhereInput;

type RefundWithOrder = Prisma.RefundCaseGetPayload<{ include: typeof refundData }>;

export const orderRef = (order: { id: string; externalOrderId: string; shop: { channel: OrderRef['channel']; code: string } }): OrderRef => ({
  id: order.id,
  externalOrderId: order.externalOrderId,
  channel: order.shop.channel,
  shopCode: order.shop.code,
});

/** Refunds as an admin sees them. */
export async function refundDetails(tx: Prisma.TransactionClient, refunds: RefundWithOrder[]): Promise<RefundDetail[]> {
  const plans = await cardPlanNames(tx, refunds.flatMap((refund) => refund.order.items));
  return refunds.map((refund) => {
    const { order } = refund;
    const labels = cardLabels(order.items);
    const paid = paidPerCard(order);
    const all = [...order.items].sort(byItemId).flatMap((item) =>
      item.units.map((card) => ({
        cardId: card.id,
        label: labels.get(card.id)!,
        sku: item.sellerSku,
        plan: plans.get(card.id) ?? item.sellerSku,
        status: card.status,
        // The refund it has now, if any.
        refundItem: card.refundItems[0],
      })),
    );
    const own = all.filter((card) => refund.items.some((item) => item.esimUnitId === card.cardId));
    const certain = refund.items.every((item) => item.pickedAt !== null);
    const platform = order.shop.channel !== 'WEBSITE';
    const open = refund.status === 'REQUESTED' || (refund.status === 'APPROVED' && !certain);
    const choices = all
      .filter((card) => own.some((o) => o.sku === card.sku))
      // Not one that another refund is certain of.
      .filter(({ refundItem }) => !refundItem || refundItem.refundCaseId === refund.id || refundItem.pickedAt === null)
      .map(({ refundItem: _, ...card }) => card);
    const needs =
      refund.status === 'REQUESTED' ? (platform ? 'seller-center' : 'decide') : refund.status === 'APPROVED' && !certain ? 'confirm-card' : null;
    return {
      id: refund.id,
      order: orderRef(order),
      externalRefundId: refund.externalRefundId,
      status: refund.status,
      reason: refund.reason,
      requestedAt: refund.requestedAt.toISOString(),
      decidedAt: refund.decidedAt?.toISOString() ?? null,
      totalMyr: refund.buyerRefundMyr?.toFixed(2) ?? null,
      cards: own.map(({ refundItem: _, ...card }) => {
        const item = refund.items.find((i) => i.esimUnitId === card.cardId)!;
        return {
          ...card,
          certain: item.pickedAt !== null,
          paidMyr: paid.get(card.cardId)!.toFixed(2),
          buyerRefundMyr: item.buyerRefundMyr?.toFixed(2) ?? null,
        };
      }),
      needs,
      // To pick from when there is more than one, and to confirm the one there is when it must be.
      choices: platform && open && (choices.length > own.length || needs === 'confirm-card') ? choices : [],
    };
  });
}
