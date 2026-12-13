import type { Prisma } from '../generated/prisma/client.js';
import { Decimal, splitMoney } from '../shared/money.js';
import { byItemId } from '../orders/card-labels.js';
import { active } from './card-refund.js';

/**
 * What the buyer paid for each card: the order's total, shared out by what was paid for each item
 * where its channel says, as Lazada does, and otherwise by the cards' prices.
 */
export function paidPerCard(order: {
  buyerPaidMyr: Decimal | null;
  items: { externalItemId: string; unitPriceMyr: Decimal; paidMyr: Decimal | null; quantity: number; units: { id: string; seq: number }[] }[];
}): Map<string, Decimal> {
  const byPaid = order.items.every((item) => item.paidMyr !== null);
  const weight = (item: (typeof order.items)[number]) => (byPaid ? item.paidMyr!.div(item.quantity) : item.unitPriceMyr);
  const cards = [...order.items]
    .sort(byItemId)
    .flatMap((item) => [...item.units].sort((a, b) => a.seq - b.seq).map((card) => ({ id: card.id, price: weight(item) })));
  const prices = cards.map((card) => card.price);
  const paid = order.buyerPaidMyr ? splitMoney(order.buyerPaidMyr, prices) : prices;
  return new Map(cards.map((card, index) => [card.id, paid[index]!]));
}

/** What keptFromBuyer reads of an order. */
export const keptData = {
  items: { include: { units: true } },
  refundCases: { where: { status: 'APPROVED' }, include: { items: { where: active } } },
} satisfies Prisma.OrderInclude;

/** A cancelled order is refunded in full, whatever its refunds approved before say. */
export const refundedInFull = (order: { cancelledAt: Date | null }) => order.cancelledAt !== null;

/** What the buyer paid and did not get back, by the refunds approved so far. */
export function keptFromBuyer(
  order: Parameters<typeof paidPerCard>[0] & {
    cancelledAt: Date | null;
    refundCases: { buyerRefundMyr: Decimal | null; items: { esimUnitId: string }[] }[];
  },
): Decimal {
  if (refundedInFull(order)) return new Decimal(0);
  const perCard = paidPerCard(order);
  const sum = (amounts: Decimal[]) => amounts.reduce((a, b) => a.plus(b), new Decimal(0));
  // A platform may not say how much: then it is what was paid for the cards.
  const back = order.refundCases.map(
    (refund) => refund.buyerRefundMyr ?? sum(refund.items.map((item) => perCard.get(item.esimUnitId)!)),
  );
  return sum([...perCard.values()]).minus(sum(back));
}
