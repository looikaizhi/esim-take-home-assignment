import { planNames } from '../catalog/plan-names.js';
import { cardPlanNames } from '../fulfilment/card-plan-names.js';
import { profitOf, type OrderWithMoney } from '../finance/order-profit.js';
import { isWaitingForAdmin } from '../fulfilment/purchase-admin.js';
import type { Prisma } from '../generated/prisma/client.js';
import { byItemId, cardLabels } from '../orders/card-labels.js';
import { refusalReason } from '../provider/refusals.js';
import { esimUsage, IN_USE } from '../provider/usage.js';
import { refundEffect } from '../refunds/card-refund.js';
import type { Config } from '../shared/config.js';
import type { CardDetail, OrderDetail, OrderSummary, RefundDetail } from './api.js';
import { orderRef } from './refund-views.js';

type Card = OrderWithMoney['items'][number]['units'][number];

const effectOn = (card: Card) => (card.refundItems[0] ? refundEffect(card.refundItems[0]) : null);

export function orderSummary(order: OrderWithMoney, feeRates: Config['feeRates']): OrderSummary {
  const profit = profitOf(order, feeRates);
  return {
    ...orderRef(order),
    placedAt: order.placedAt.toISOString(),
    state: order.cancelledAt ? 'cancelled' : !order.paidAt ? 'unpaid' : order.shippedAt ? 'shipped' : 'paid',
    cards: [...order.items]
      .sort(byItemId)
      .flatMap((item) => [...item.units].sort((a, b) => a.seq - b.seq).map((card) => ({ status: card.status, refund: effectOn(card) }))),
    profitMyr: profit?.profitMyr ?? null,
    estimated: profit?.estimated ?? false,
    reviewNote: order.reviewNote,
  };
}

/** No QR code and no buyer's details: an admin needs neither. */
export async function orderDetail(
  tx: Prisma.TransactionClient,
  order: OrderWithMoney,
  refunds: RefundDetail[],
  feeRates: Config['feeRates'],
): Promise<OrderDetail> {
  const plans = await planNames(tx, order.items.map((item) => item.productCode));
  const cardPlans = await cardPlanNames(tx, order.items);
  const labels = cardLabels(order.items);
  const items = [...order.items].sort(byItemId);
  const planOf = (item: (typeof items)[number]) => plans.get(item.productCode ?? '') ?? item.sellerSku;
  const website = order.shop.channel === 'WEBSITE';
  return {
    ...orderSummary(order, feeRates),
    channelStatus: order.channelStatus,
    buyerPaidMyr: order.buyerPaidMyr?.toFixed(2) ?? null,
    buyerRegion: order.buyerRegion,
    isRepeatBuyer: order.isRepeatBuyer,
    orderPage: order.pageToken ? `/orders/${order.pageToken}` : null,
    items: items.map((item) => ({
      id: item.id,
      plan: planOf(item),
      sku: item.sellerSku,
      quantity: item.quantity,
      unitPriceMyr: item.unitPriceMyr.toFixed(2),
      canPickProduct: item.productCode === null && order.paidAt !== null && order.cancelledAt === null,
    })),
    cardDetails: items.flatMap((item) =>
      [...item.units].sort((a, b) => a.seq - b.seq).map((card) => cardDetail(card, labels.get(card.id)!, cardPlans.get(card.id) ?? item.sellerSku, website)),
    ),
    profit: profitOf(order, feeRates),
    refunds,
  };
}

function cardDetail(card: Card, label: string, plan: string, website: boolean): CardDetail {
  const refund = effectOn(card);
  return {
    id: card.id,
    label,
    plan,
    status: card.status,
    refund,
    iccid: card.iccid,
    providerOrderNo: card.attempts.find((attempt) => attempt.activeUnitId === card.id)?.providerOrderNo ?? null,
    usage: card.iccid ? esimUsage(card.providerOrderStatus, card.profileState) : null,
    deliveredAt: card.deliveredAt?.toISOString() ?? null,
    terminatedAt: card.terminatedAt?.toISOString() ?? null,
    terminateError: card.providerOrderStatus === IN_USE ? card.terminateError : null,
    attempts: card.attempts.map((attempt) => ({
      id: attempt.id,
      attemptNo: attempt.attemptNo,
      status: attempt.status,
      productCode: attempt.productCode,
      failure: attempt.failureCode && refusalReason(attempt.failureCode),
      waitingForAdmin: isWaitingForAdmin(attempt),
    })),
    canResend: !website && card.status === 'DELIVERED' && refund === null,
    canRetry: card.status === 'FAILED' && refund === null,
    canRefund: website && refund === null && card.status !== 'CANCELLED' && card.status !== 'REFUNDED',
  };
}
