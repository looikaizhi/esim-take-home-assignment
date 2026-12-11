import type { Decimal } from '../shared/money.js';
import { splitMoney } from '../shared/money.js';
import { byItemId } from '../orders/card-labels.js';

/** What the buyer paid for each card: the order's total, shared out by the cards' prices. */
export function paidPerCard(order: {
  buyerPaidMyr: Decimal | null;
  items: { externalItemId: string; unitPriceMyr: Decimal; units: { id: string; seq: number }[] }[];
}): Map<string, Decimal> {
  const cards = [...order.items]
    .sort(byItemId)
    .flatMap((item) => [...item.units].sort((a, b) => a.seq - b.seq).map((card) => ({ id: card.id, price: item.unitPriceMyr })));
  const prices = cards.map((card) => card.price);
  const paid = order.buyerPaidMyr ? splitMoney(order.buyerPaidMyr, prices) : prices;
  return new Map(cards.map((card, index) => [card.id, paid[index]!]));
}
