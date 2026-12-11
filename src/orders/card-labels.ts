/**
 * "Card 1 of 3" for every card of an order, counted across the items with the same SKU. Items in
 * the order of their ids, cards by their position in the item.
 */
export function cardLabels(
  items: { externalItemId: string; sellerSku: string; quantity: number; units: { id: string; seq: number }[] }[],
): Map<string, string> {
  const totals = new Map<string, number>();
  for (const item of items) totals.set(item.sellerSku, (totals.get(item.sellerSku) ?? 0) + item.quantity);
  const counted = new Map<string, number>();
  const labels = new Map<string, string>();
  for (const item of [...items].sort(byItemId)) {
    for (const card of [...item.units].sort((a, b) => a.seq - b.seq)) {
      const number = (counted.get(item.sellerSku) ?? 0) + 1;
      counted.set(item.sellerSku, number);
      labels.set(card.id, `Card ${number} of ${totals.get(item.sellerSku)}`);
    }
  }
  return labels;
}

/** Item ids in their natural order: 2 before 10. */
export function byItemId(a: { externalItemId: string }, b: { externalItemId: string }): number {
  return a.externalItemId.localeCompare(b.externalItemId, 'en', { numeric: true });
}
