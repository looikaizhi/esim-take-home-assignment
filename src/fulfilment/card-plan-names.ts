import { planNames } from '../catalog/plan-names.js';
import type { Prisma } from '../generated/prisma/client.js';

/**
 * The plan each card of these items is, by card id: the product its counting purchase attempt
 * bought or is buying, as an admin may have bought another. A card with none, as its purchase
 * failed, is the product of its last attempt, which a retry buys again; one never tried, the
 * product ordered. A card whose plan is not known is missing.
 */
export async function cardPlanNames(
  tx: Prisma.TransactionClient,
  items: { productCode: string | null; units: { id: string }[] }[],
): Promise<Map<string, string>> {
  const cardIds = items.flatMap((item) => item.units.map((card) => card.id));
  const attempts = await tx.providerOrder.findMany({ where: { esimUnitId: { in: cardIds } }, orderBy: { attemptNo: 'asc' } });
  const counted = new Set(attempts.filter((attempt) => attempt.activeUnitId).map((attempt) => attempt.esimUnitId));
  const bought = new Map<string, string>();
  for (const attempt of attempts) {
    // The counting one; failing that, the last one wins.
    if (attempt.activeUnitId || !counted.has(attempt.esimUnitId)) bought.set(attempt.esimUnitId, attempt.productCode);
  }
  const codeByCard = items.flatMap((item) => item.units.map((card) => [card.id, bought.get(card.id) ?? item.productCode] as const));
  const plans = await planNames(tx, codeByCard.map(([, code]) => code));
  return new Map(codeByCard.flatMap(([cardId, code]) => (code && plans.has(code) ? [[cardId, plans.get(code)!] as const] : [])));
}
