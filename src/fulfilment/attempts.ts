import type { Prisma, ProviderOrder } from '../generated/prisma/client.js';
import { lockOrder } from '../orders/lock-order.js';
import { roundMoney, type Decimal } from '../shared/money.js';

/**
 * A new purchase attempt for a card, with a new idempotency key. The card must have no live
 * attempt: the database allows one (activeUnitId is unique).
 */
export async function createAttempt(
  tx: Prisma.TransactionClient,
  cardId: string,
  productCode: string,
  usdToMyr: Decimal,
  nextRunAt: Date,
): Promise<void> {
  const last = await tx.providerOrder.findFirst({ where: { esimUnitId: cardId }, orderBy: { attemptNo: 'desc' } });
  const attemptNo = (last?.attemptNo ?? 0) + 1;
  const product = await tx.providerProduct.findUniqueOrThrow({ where: { productCode } });
  await tx.providerOrder.create({
    data: {
      esimUnitId: cardId,
      activeUnitId: cardId,
      attemptNo,
      channelOrderNo: `${cardId}-${attemptNo}`,
      productCode,
      // The cost as we know it now, and the rate to convert it at.
      netPriceUsd: product.netPriceUsd,
      fxRate: usdToMyr,
      nextRunAt,
    },
  });
}

/** What an attempt's eSIM costs us, in MYR. */
export function esimCost(attempt: { netPriceUsd: Decimal; fxRate: Decimal }): Decimal {
  return roundMoney(attempt.netPriceUsd.times(attempt.fxRate));
}

/** Takes the order lock for an attempt's order, then reads the attempt again. */
export async function lockAttempt(
  tx: Prisma.TransactionClient,
  where: Prisma.ProviderOrderWhereUniqueInput,
): Promise<ProviderOrder> {
  const found = await tx.providerOrder.findUnique({
    where,
    include: { esimUnit: { include: { orderItem: { select: { orderId: true } } } } },
  });
  if (!found) throw new Error(`No purchase attempt matches ${JSON.stringify(where)}`);
  await lockOrder(tx, found.esimUnit.orderItem.orderId);
  return tx.providerOrder.findUniqueOrThrow({ where: { id: found.id } });
}
