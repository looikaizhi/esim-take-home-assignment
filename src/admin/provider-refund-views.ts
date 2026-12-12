import { planNames } from '../catalog/plan-names.js';
import type { Prisma } from '../generated/prisma/client.js';
import { cardLabels } from '../orders/card-labels.js';
import { extraRefundRef, providerRefundState } from '../refunds/provider-refunds.js';
import type { ProviderRefundDetail } from './api.js';
import { orderRef } from './refund-views.js';

const cardData = {
  attempts: true,
  orderItem: { include: { order: { include: { shop: true, items: { include: { units: true } } } } } },
} satisfies Prisma.EsimUnitInclude;

type CardWithOrder = Prisma.EsimUnitGetPayload<{ include: typeof cardData }>;

/** Every eSIM we paid for in vain, or those whose money is not recorded yet; the newest order first. */
export async function providerRefundDetails(tx: Prisma.TransactionClient, show: 'all' | 'outstanding'): Promise<ProviderRefundDetail[]> {
  const refunded = await tx.refundItem.findMany({
    where: { refundCase: { status: 'APPROVED' }, esimUnit: { status: 'REFUNDED' }, ...(show === 'outstanding' ? { providerRefundUsd: null } : {}) },
    include: { refundCase: true, esimUnit: { include: cardData } },
  });
  const extra = await tx.providerOrder.findMany({ where: { status: 'EXTRA' }, include: { esimUnit: { include: cardData } } });
  const credits = await tx.financeEntry.findMany({ where: { ref: { in: extra.map((attempt) => extraRefundRef(attempt.id)) } } });
  // The plan of the eSIM the provider sold us: an admin may have bought another product than the one ordered.
  const attempts = [...refunded.flatMap((item) => item.esimUnit.attempts), ...extra];
  const plans = await planNames(tx, attempts.map((attempt) => attempt.productCode));

  const about = (card: CardWithOrder, productCode: string) => ({
    order: orderRef(card.orderItem.order),
    placedAt: card.orderItem.order.placedAt.toISOString(),
    label: cardLabels(card.orderItem.order.items).get(card.id)!,
    plan: plans.get(productCode) ?? card.orderItem.sellerSku,
  });
  const rows = [
    ...refunded.flatMap((item) => {
      const state = providerRefundState(item);
      const bought = item.esimUnit.attempts.find((attempt) => attempt.activeUnitId === item.esimUnitId);
      if (!state || !bought) return [];
      return {
        kind: 'refund' as const,
        id: item.id,
        ...about(item.esimUnit, bought.productCode),
        providerOrderNo: bought.providerOrderNo,
        iccid: item.esimUnit.iccid,
        costUsd: bought.netPriceUsd.toFixed(2),
        state,
        amountUsd: item.providerRefundUsd?.toFixed(2) ?? null,
      };
    }),
    ...extra.map((attempt) => {
      const credit = credits.find((entry) => entry.ref === extraRefundRef(attempt.id));
      return {
        kind: 'extra' as const,
        id: attempt.id,
        ...about(attempt.esimUnit, attempt.productCode),
        providerOrderNo: attempt.providerOrderNo,
        iccid: attempt.iccid,
        costUsd: attempt.netPriceUsd.toFixed(2),
        state: credit ? ('recorded' as const) : attempt.refundRequestedAt ? ('waiting' as const) : ('not requested' as const),
        amountUsd: credit?.amount.toFixed(2) ?? null,
      };
    }),
  ];
  return rows
    .filter((row) => show === 'all' || row.state !== 'recorded')
    .sort((a, b) => b.placedAt.localeCompare(a.placedAt));
}
