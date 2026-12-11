import type { Channel, EntrySource, Prisma } from '../generated/prisma/client.js';
import { esimCost } from '../fulfilment/attempts.js';
import { active } from '../refunds/card-refund.js';
import { paidPerCard } from '../refunds/paid-per-card.js';
import { awaitedProviderRefunds, type AwaitedProviderRefund } from '../refunds/provider-refunds.js';
import { Decimal, roundMoney } from '../shared/money.js';

/** What an order's profit is worked out from. */
export const profitData = {
  shop: true,
  items: {
    include: {
      units: {
        include: {
          attempts: { orderBy: { attemptNo: 'asc' } },
          refundItems: { where: active, include: { refundCase: true } },
        },
      },
    },
  },
  refundCases: { where: { status: 'APPROVED' }, include: { items: { where: active } } },
  financeEntries: { orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] },
} satisfies Prisma.OrderInclude;

export type OrderWithMoney = Prisma.OrderGetPayload<{ include: typeof profitData }>;

export interface OrderProfit {
  profitMyr: string;
  /** The platform has not reported all its money, or a card is still to be bought. */
  estimated: boolean;
  /** The ledger. Platform money counts once all of it has come: until then an estimate stands in for it. */
  entries: {
    source: EntrySource;
    label: string;
    cardId: string | null;
    amount: string;
    currency: string;
    fxRate: string | null;
    amountMyr: string;
    occurredAt: string;
    counted: boolean;
  }[];
  /** What we expect, and have not recorded. null: we cannot tell how much, and it is not in the profit. */
  estimates: { label: string; cardId: string | null; amountMyr: string | null }[];
  /** eSIMs we paid for in vain, whose Provider Refund is not recorded: not the same as 0. */
  awaitedProviderRefunds: AwaitedProviderRefund[];
}

/** An order's profit: the sum of its ledger, with estimates for what is still to come. null until it is paid. */
export function profitOf(order: OrderWithMoney, feeRates: Record<Channel, Decimal>): OrderProfit | null {
  if (!order.paidAt) return null;
  const cards = order.items.flatMap((item) => item.units);
  const toBuy = cards.filter((card) => ['QUEUED', 'PURCHASING', 'FAILED'].includes(card.status));

  const estimates: { label: string; cardId: string | null; amountMyr: Decimal | null }[] = [];
  if (!order.settledAt) {
    estimates.push({ label: 'Income after fees', cardId: null, amountMyr: expectedIncome(order, feeRates[order.shop.channel]) });
  }
  for (const card of toBuy) {
    // Refunded, and not being bought right now: it will not be.
    if (card.status !== 'PURCHASING' && card.refundItems[0]?.refundCase.status === 'APPROVED') continue;
    // No attempt: its SKU is unknown, and so is its cost until an admin picks its product.
    const attempt = card.attempts.at(-1);
    estimates.push({ label: 'eSIM cost', cardId: card.id, amountMyr: attempt ? esimCost(attempt).neg() : null });
  }

  const entries = order.financeEntries.map((entry) => ({ ...entry, counted: entry.source !== 'CHANNEL' || order.settledAt !== null }));
  const profit = [...entries.filter((entry) => entry.counted), ...estimates].reduce(
    (sum, { amountMyr }) => sum.plus(amountMyr ?? 0),
    new Decimal(0),
  );
  return {
    profitMyr: profit.toFixed(2),
    estimated: !order.settledAt || toBuy.length > 0,
    entries: entries.map((entry) => ({
      source: entry.source,
      label: entry.label,
      cardId: entry.esimUnitId,
      amount: entry.amount.toFixed(2),
      currency: entry.currency,
      fxRate: entry.fxRate?.toFixed(Math.max(2, entry.fxRate.decimalPlaces())) ?? null,
      amountMyr: entry.amountMyr.toFixed(2),
      occurredAt: entry.occurredAt.toISOString(),
      counted: entry.counted,
    })),
    estimates: estimates.map((estimate) => ({ ...estimate, amountMyr: estimate.amountMyr?.toFixed(2) ?? null })),
    awaitedProviderRefunds: awaitedProviderRefunds(cards, order.financeEntries),
  };
}

/** What the platform will have paid us in the end: what the buyer paid and did not get back, less its fee. */
function expectedIncome(order: OrderWithMoney, feeRate: Decimal): Decimal {
  const perCard = paidPerCard(order);
  const sum = (amounts: Decimal[]) => amounts.reduce((a, b) => a.plus(b), new Decimal(0));
  // A platform may not say how much: then it is what was paid for the cards.
  const back = order.refundCases.map(
    (refund) => refund.buyerRefundMyr ?? sum(refund.items.map((item) => perCard.get(item.esimUnitId)!)),
  );
  return roundMoney(sum([...perCard.values()]).minus(sum(back)).times(new Decimal(1).minus(feeRate)));
}
