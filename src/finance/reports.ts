import { Injectable } from '@nestjs/common';
import { destinationRank } from '../catalog/listing-text.js';
import type { Channel, ProductType } from '../generated/prisma/client.js';
import { byItemId } from '../orders/card-labels.js';
import { paidPerCard, refundedInFull } from '../refunds/paid-per-card.js';
import { Config } from '../shared/config.js';
import { Database } from '../shared/database.js';
import { Decimal, splitMoney } from '../shared/money.js';
import { profitData, profitOf, type OrderProfit, type OrderWithMoney } from './order-profit.js';

export interface ReportFigures {
  /** Cards that were paid for, and how many of them were refunded. */
  cards: number;
  refundedCards: number;
  refundRatePercent: string;
  profitMyr: string;
  /** It holds an order whose profit is estimated. */
  estimated: boolean;
}

export interface ReportRow extends ReportFigures {
  channel: Channel;
  /** null: cards whose SKU we do not know, until an admin picks their product. */
  destination: string | null;
  type: ProductType | null;
}

export interface Report {
  rows: ReportRow[];
  total: ReportFigures;
}

/** The dates asked for make no range of days. */
export class InvalidRange extends Error {}

const DAY = 24 * 60 * 60 * 1000;
const CHANNELS: Channel[] = ['SHOPEE', 'LAZADA', 'WEBSITE'];

/** Which of our listings earn money, and which sell but lose it again to refunds. */
@Injectable()
export class Reports {
  constructor(
    private readonly database: Database,
    private readonly config: Config,
  ) {}

  /**
   * Profit and refund rate by channel, destination and type, of the orders placed from one day to
   * another, both included, as days in Malaysia. A refund counts on the day of its order.
   */
  async build(from: string, to: string): Promise<Report> {
    const start = startOfDay(from);
    const end = new Date(startOfDay(to).getTime() + DAY);
    if (start >= end) throw new InvalidRange(`${from} is after ${to}`);
    const orders = await this.database.order.findMany({
      where: { placedAt: { gte: start, lt: end }, paidAt: { not: null } },
      include: profitData,
    });
    const codes = orders.flatMap((order) => order.items.map((item) => item.productCode)).filter((code) => code !== null);
    const products = await this.database.providerProduct.findMany({ where: { productCode: { in: codes } } });

    const rows = new Map<string, Row>();
    for (const order of orders) {
      const profit = profitOf(order, this.config.feeRates)!; // it is paid
      const shares = sharePerItem(order, profit);
      for (const item of order.items) {
        const product = products.find((p) => p.productCode === item.productCode);
        const key = { channel: order.shop.channel, destination: product?.destination ?? null, type: product?.productType ?? null };
        const name = Object.values(key).join();
        const row = rows.get(name) ?? { ...key, cards: 0, refundedCards: 0, profit: new Decimal(0), estimated: false };
        row.cards += item.units.length;
        row.refundedCards += item.units.filter(isRefunded).length;
        row.profit = row.profit.plus(shares.get(item.id)!);
        row.estimated ||= profit.estimated;
        rows.set(name, row);
      }
    }

    const sorted = [...rows.values()].sort((a, b) => rank(a) - rank(b) || (a.type ?? '').localeCompare(b.type ?? ''));
    return {
      rows: sorted.map((row) => ({ channel: row.channel, destination: row.destination, type: row.type, ...figures([row]) })),
      total: figures(sorted),
    };
  }
}

interface Row {
  channel: Channel;
  destination: string | null;
  type: ProductType | null;
  cards: number;
  refundedCards: number;
  profit: Decimal;
  estimated: boolean;
}

type Card = OrderWithMoney['items'][number]['units'][number];

const isRefunded = (card: Card) => card.refundItems.some((item) => item.refundCase.status === 'APPROVED');

/**
 * An order's profit, item by item. What belongs to a card goes to its item. The rest is shared out
 * by price: for a platform, whose money comes with the refunds taken off already, by the prices
 * less those refunds. On the website a refund belongs to its card, so it is in there once already.
 */
function sharePerItem(order: OrderWithMoney, profit: OrderProfit): Map<string, Decimal> {
  const items = [...order.items].sort(byItemId);
  const amounts = [...profit.entries.filter((entry) => entry.counted), ...profit.estimates];
  const sum = (some: typeof amounts) => some.reduce((total, { amountMyr }) => total.plus(amountMyr ?? 0), new Decimal(0));

  const paid = paidPerCard(order);
  const price = (card: Card) => paid.get(card.id)!;
  const left = (card: Card) => {
    const [refund] = card.refundItems;
    if (!refund || !isRefunded(card)) return price(card);
    return Decimal.max(0, price(card).minus(refund.buyerRefundMyr ?? price(card)));
  };
  const weigh = (weight: (card: Card) => Decimal) =>
    items.map((item) => item.units.reduce((total, card) => total.plus(weight(card)), new Decimal(0)));
  const prices = weigh(price);
  const afterRefunds = weigh(left);
  const byPrice = order.shop.channel === 'WEBSITE' || refundedInFull(order) || afterRefunds.every((weight) => weight.isZero());

  const shared = splitMoney(sum(amounts.filter((amount) => amount.cardId === null)), byPrice ? prices : afterRefunds);
  return new Map(
    items.map((item, index) => {
      const own = amounts.filter((amount) => item.units.some((card) => card.id === amount.cardId));
      return [item.id, shared[index]!.plus(sum(own))];
    }),
  );
}

function figures(rows: Row[]): ReportFigures {
  const cards = rows.reduce((sum, row) => sum + row.cards, 0);
  const refundedCards = rows.reduce((sum, row) => sum + row.refundedCards, 0);
  return {
    cards,
    refundedCards,
    refundRatePercent: (cards === 0 ? 0 : (refundedCards * 100) / cards).toFixed(2),
    profitMyr: rows.reduce((sum, row) => sum.plus(row.profit), new Decimal(0)).toFixed(2),
    estimated: rows.some((row) => row.estimated),
  };
}

/** Channels in the order above, then destinations as our listings have them, then unknown ones. */
function rank(row: Row): number {
  return CHANNELS.indexOf(row.channel) * 100 + (row.destination === null ? 99 : destinationRank(row.destination));
}

/** Midnight in Malaysia, which has no summer time. */
function startOfDay(day: string): Date {
  const date = new Date(`${day}T00:00:00+08:00`);
  const real = !Number.isNaN(date.getTime()) && new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10) === day;
  if (!real) throw new InvalidRange(`"${day}" is not a day, such as 2026-01-31`);
  if (day < '2000-01-01' || day > '2099-12-31') throw new InvalidRange(`${day} is not a day from 2000 to 2099`);
  return date;
}
