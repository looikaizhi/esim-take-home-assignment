import { planNames } from '../catalog/plan-names.js';
import type { DeliverableCard } from '../channels/marketplace.js';
import type { EsimUnit, OrderItem, Prisma } from '../generated/prisma/client.js';
import { cardLabels } from '../orders/card-labels.js';

/** A card as its buyer is told about it; null while it has no eSIM. */
export async function deliverableCard(
  tx: Prisma.TransactionClient,
  items: (OrderItem & { units: EsimUnit[] })[],
  card: EsimUnit,
): Promise<DeliverableCard | null> {
  if (!card.lpa || !card.latestActivationAt) return null;
  const item = items.find((i) => i.id === card.orderItemId)!;
  const plans = await planNames(tx, [item.productCode]);
  return {
    label: cardLabels(items).get(card.id)!,
    plan: plans.get(item.productCode ?? '') ?? item.sellerSku,
    latestActivationAt: card.latestActivationAt,
    lpa: card.lpa,
  };
}
