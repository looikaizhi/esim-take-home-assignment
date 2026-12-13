import { Injectable } from '@nestjs/common';
import type { z } from 'zod';
import type { Prisma, RefundCase, RefundItem } from '../generated/prisma/client.js';
import { lockOrder } from '../orders/lock-order.js';
import { esimUsage, type Usage } from '../provider/usage.js';
import { Clock } from '../shared/clock.js';
import { Database } from '../shared/database.js';
import { noRefund } from './card-refund.js';
import { CardUsage } from './card-usage.js';
import { paidPerCard } from './paid-per-card.js';
import { amountOrRefuse, RefundRefused } from './refund-refused.js';
import type { refundRequest } from './refund-request.js';
import { releaseCards } from './release-cards.js';
import { stopCard } from './stop-card.js';

export type RefundRequest = z.infer<typeof refundRequest>;

export type RefundWithItems = RefundCase & { items: RefundItem[] };

/** A card as an admin sees it before deciding its refund. */
export interface ReviewedCard {
  cardId: string;
  usage: Usage;
  paidMyr: string;
  /** What the buyer gets back unless the admin says otherwise; null when the admin must say. */
  defaultMyr: string | null;
}

/** Who opened a website refund: the prefix of its externalRefundId. */
const BUYER = 'buyer:';
const ADMIN = 'admin:';

/** Whether a buyer opened this refund, rather than an admin. */
export const isBuyers = (refund: RefundCase) => refund.externalRefundId.startsWith(BUYER);

/** Refunds of website orders: buyers ask for them, admins decide them. */
@Injectable()
export class Refunds {
  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly usage: CardUsage,
  ) {}

  /** A buyer asks to refund cards of their order. The cards are held until it is decided. */
  request(orderId: string, request: RefundRequest): Promise<RefundWithItems> {
    return this.open(orderId, BUYER, request);
  }

  /** An admin opens a refund, for example because we cannot supply the eSIM. */
  async openByAdmin(orderId: string, request: RefundRequest): Promise<RefundWithItems> {
    await this.mustBeWebsite(orderId);
    return this.open(orderId, ADMIN, request);
  }

  /** The buyer takes a request back, and the cards go on as before. null when there is no such refund. */
  async withdraw(orderId: string, refundId: string): Promise<RefundWithItems | null> {
    const refund = await this.database.refundCase.findFirst({ where: { id: refundId, orderId } });
    if (!refund) return null;
    if (!isBuyers(refund)) throw new RefundRefused('This refund was opened by us');
    return this.release(refund);
  }

  /** The admin says no, and the cards go on as before. */
  async reject(refundId: string): Promise<void> {
    const refund = await this.database.refundCase.findUniqueOrThrow({ where: { id: refundId } });
    await this.mustBeWebsite(refund.orderId);
    await this.release(refund);
  }

  /**
   * What an admin needs to know first: whether each card was used, as the provider says now. Of
   * the refund's cards, and of these others of its order that it could be for instead.
   */
  async review(refundId: string, others: string[] = []): Promise<ReviewedCard[]> {
    const { order, items } = await this.database.refundCase.findUniqueOrThrow({
      where: { id: refundId },
      include: { items: true, order: { include: { items: { include: { units: true } } } } },
    });
    const paid = paidPerCard(order);
    const cards = [...paid].filter(([cardId]) => others.includes(cardId) || items.some((item) => item.esimUnitId === cardId));
    const reviewed: ReviewedCard[] = [];
    for (const [cardId, amount] of cards) {
      const usage = await this.usage.check(cardId).catch(() => this.usage.recorded(cardId));
      const paidMyr = amount.toFixed(2);
      reviewed.push({ cardId, usage, paidMyr, defaultMyr: usage === 'unused' ? paidMyr : null });
    }
    return reviewed;
  }

  /**
   * The admin says yes: the cards stop for good, and the buyer gets these amounts back, by card.
   * An unused card without an amount is refunded in full; any other needs one. `seen` is whether
   * each card was used, as the admin saw it when deciding. A card used since is refused, and
   * checked again once the order is held: its amount was decided for an eSIM nobody had used.
   */
  async approve(refundId: string, { seen, amounts = {} }: { seen: Record<string, Usage>; amounts?: Record<string, string> }): Promise<void> {
    const { orderId } = await this.database.refundCase.findUniqueOrThrow({ where: { id: refundId } });
    await this.mustBeWebsite(orderId);
    const reviewed = await this.review(refundId); // asks the provider, so before the transaction
    const stranger = Object.keys({ ...amounts, ...seen }).find((cardId) => !reviewed.some((card) => card.cardId === cardId));
    if (stranger) throw new RefundRefused(`Card ${stranger} is not in this refund`);
    const refuseIfUsedSince = (cardId: string, usage: Usage) => {
      const seenUsage = seen[cardId];
      if (!seenUsage) throw new RefundRefused(`Look at whether card ${cardId} was used first`);
      if (usage === 'used' && seenUsage !== 'used') throw new RefundRefused(`Card ${cardId} has been used since you looked: look again`);
    };
    for (const { cardId, usage } of reviewed) refuseIfUsedSince(cardId, usage);
    const back = reviewed.map(({ cardId, usage, paidMyr, defaultMyr }) => {
      const text = amounts[cardId] ?? defaultMyr;
      if (text === null) throw new RefundRefused(`Card ${cardId} is ${usage}: enter the amount`);
      const amount = amountOrRefuse(text);
      if (amount.gt(paidMyr)) throw new RefundRefused(`RM ${paidMyr} was paid for card ${cardId}: no more can go back`);
      return { cardId, amount };
    });

    const now = this.clock.now();
    await this.database.$transaction(async (tx) => {
      await lockOrder(tx, orderId);
      // A notice of use may have come since the provider was asked.
      for (const card of await tx.esimUnit.findMany({ where: { id: { in: back.map(({ cardId }) => cardId) } } })) {
        refuseIfUsedSince(card.id, esimUsage(card.providerOrderStatus, card.profileState));
      }
      await this.decide(tx, refundId, 'APPROVED');
      for (const { cardId, amount } of back) {
        const item = await tx.refundItem.update({
          where: { refundCaseId_esimUnitId: { refundCaseId: refundId, esimUnitId: cardId } },
          data: { buyerRefundMyr: amount },
        });
        await tx.financeEntry.create({
          data: {
            ref: `buyer-refund:${item.id}`,
            orderId,
            esimUnitId: cardId,
            source: 'CHANNEL',
            label: 'Buyer Refund',
            amount: amount.neg(),
            currency: 'MYR',
            amountMyr: amount.neg(),
            occurredAt: now,
          },
        });
        await stopCard(tx, cardId);
      }
    });
  }

  private open(orderId: string, by: string, { requestId, cards, reason }: RefundRequest): Promise<RefundWithItems> {
    return this.database.$transaction(async (tx) => {
      await lockOrder(tx, orderId);
      const externalRefundId = by + requestId;
      const saved = await tx.refundCase.findUnique({
        where: { orderId_externalRefundId: { orderId, externalRefundId } },
        include: { items: true },
      });
      if (saved) {
        const same = saved.items.length === cards.length && saved.items.every((item) => cards.includes(item.esimUnitId));
        if (!same) throw new RefundRefused(`Refund request ${requestId} was received before for other cards`);
        return saved;
      }

      const refundable = await tx.esimUnit.findMany({
        where: {
          id: { in: cards },
          orderItem: { orderId },
          status: { notIn: ['CANCELLED', 'REFUNDED'] },
          ...noRefund,
        },
      });
      const refused = cards.find((id) => !refundable.some((card) => card.id === id));
      if (refused) throw new RefundRefused(`Card ${refused} is refunded already, or has a refund open`);
      const now = this.clock.now();
      return tx.refundCase.create({
        data: {
          orderId,
          externalRefundId,
          reason: reason ?? null,
          requestedAt: now,
          // Whoever asks picks the cards, so they are certain from the start.
          items: { create: cards.map((id) => ({ esimUnitId: id, activeUnitId: id, pickedAt: now })) },
        },
        include: { items: true },
      });
    });
  }

  private release(refund: RefundCase): Promise<RefundWithItems> {
    return this.database.$transaction(async (tx) => {
      await lockOrder(tx, refund.orderId);
      await this.decide(tx, refund.id, 'REJECTED');
      await releaseCards(tx, { refundCaseId: refund.id }, this.clock.now());
      return tx.refundCase.findUniqueOrThrow({ where: { id: refund.id }, include: { items: true } });
    });
  }

  private async decide(tx: Prisma.TransactionClient, refundId: string, status: 'APPROVED' | 'REJECTED'): Promise<void> {
    const decided = await tx.refundCase.updateMany({
      where: { id: refundId, status: 'REQUESTED' },
      data: { status, decidedAt: this.clock.now() },
    });
    if (decided.count === 0) throw new RefundRefused('This refund is decided already');
  }

  /** Shopee and Lazada refunds are decided in their seller centers. */
  private async mustBeWebsite(orderId: string): Promise<void> {
    const { shop } = await this.database.order.findUniqueOrThrow({ where: { id: orderId }, include: { shop: true } });
    if (shop.channel !== 'WEBSITE') throw new RefundRefused(`Refunds of shop ${shop.code} are decided in its seller center`);
  }
}
