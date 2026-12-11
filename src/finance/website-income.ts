import type { Prisma } from '../generated/prisma/client.js';
import { roundMoney, type Decimal } from '../shared/money.js';

/**
 * The buyer has paid us for a website order, less the payment gateway's fee. Nothing more is to
 * come, so the order is settled at once.
 */
export async function recordWebsiteIncome(
  tx: Prisma.TransactionClient,
  order: { id: string; paid: Decimal; paidAt: Date },
  feeRate: Decimal,
): Promise<void> {
  const fee = roundMoney(order.paid.times(feeRate));
  const row = (ref: string, label: string, amount: Decimal) => ({
    ref: `${ref}:${order.id}`,
    orderId: order.id,
    source: 'CHANNEL' as const,
    label,
    amount,
    currency: 'MYR',
    amountMyr: amount,
    occurredAt: order.paidAt,
  });
  await tx.financeEntry.createMany({
    data: [row('buyer-paid', 'Buyer paid', order.paid), row('gateway-fee', 'Gateway fee', fee.neg())],
  });
  await tx.order.update({ where: { id: order.id }, data: { settledAt: order.paidAt } });
}
