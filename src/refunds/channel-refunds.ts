import { Injectable } from '@nestjs/common';
import { reopenSettlement } from '../finance/reopen-settlement.js';
import type { EsimUnit, Order, OrderItem, Prisma, RefundStatus } from '../generated/prisma/client.js';
import { byItemId } from '../orders/card-labels.js';
import { flagForReview } from '../orders/flag-for-review.js';
import { lockOrder } from '../orders/lock-order.js';
import { esimUsage } from '../provider/usage.js';
import { Clock } from '../shared/clock.js';
import { Database } from '../shared/database.js';
import { splitMoney } from '../shared/money.js';
import { active, noRefund } from './card-refund.js';
import type { ChannelRefund } from './channel-refund.js';
import { RefundRefused } from './refund-refused.js';
import { releaseCards } from './release-cards.js';
import { stopCard } from './stop-card.js';

/**
 * Refunds of Shopee and Lazada orders. They are decided in the seller centers, and we follow. A
 * platform says how many cards of an item, not which: we hold the ones that cost us least, and
 * stop none for good until there is no choice left, or an admin has confirmed them.
 */
@Injectable()
export class ChannelRefunds {
  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
  ) {}

  /**
   * Saves what a platform reports about an order's refunds: nothing on one that was never paid.
   * Cancelling an order refunds every card, so after it only the totals still follow. In the
   * transaction that saved the order, so that nothing can happen to its cards between the two.
   */
  async receive(tx: Prisma.TransactionClient, orderId: string, refunds: ChannelRefund[]): Promise<void> {
    if (refunds.length === 0) return;
    await lockOrder(tx, orderId);
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { items: true } });
    if (!order.paidAt) return;
    // The rejected ones first: the cards they let go may be what another one is for.
    const rejectedFirst = [...refunds].sort((a, b) => Number(b.status === 'REJECTED') - Number(a.status === 'REJECTED'));
    for (const refund of rejectedFirst) await this.follow(tx, order, refund);
    await this.settleCards(tx, orderId);
  }

  /**
   * An admin says which cards a refund is for: as many of each SKU as the platform reported. They
   * can change it until the platform approves. A card another refund merely guessed can be taken:
   * that one guesses again.
   */
  async confirm(refundId: string, cardIds: string[]): Promise<void> {
    const { order } = await this.database.refundCase.findUniqueOrThrow({
      where: { id: refundId },
      include: { order: { include: { shop: true } } },
    });
    if (order.shop.channel === 'WEBSITE') throw new RefundRefused('The buyer says which cards a website refund is for');
    await this.database.$transaction(async (tx) => {
      await lockOrder(tx, order.id);
      const refund = await tx.refundCase.findUniqueOrThrow({
        where: { id: refundId },
        include: { items: { where: active, include: { esimUnit: { include: { orderItem: true } } } } },
      });
      if (refund.items.length === 0) throw new RefundRefused('This refund has no cards');
      if (refund.status === 'APPROVED' && refund.items.every((item) => item.pickedAt)) {
        throw new RefundRefused('The cards of this refund are certain already');
      }

      const held = refund.items.map((item) => item.esimUnit);
      const picked = await tx.esimUnit.findMany({
        where: { id: { in: cardIds }, orderItem: { orderId: order.id } },
        include: { orderItem: true, refundItems: { where: active } },
      });
      const skus = (cards: CardOfItem[]) => cards.map((c) => c.orderItem.sellerSku).sort().join();
      if (picked.length !== cardIds.length || skus(picked) !== skus(held)) {
        throw new RefundRefused('Pick as many cards of each SKU as the refund is for');
      }
      const dropped = refund.items.filter((item) => !cardIds.includes(item.esimUnitId));
      if (refund.status === 'APPROVED' && dropped.some((item) => item.pickedAt)) {
        throw new RefundRefused('A card that is refunded already cannot be changed');
      }
      const added = picked.filter((card) => !held.some((h) => h.id === card.id));
      const taken = added.flatMap((card) => card.refundItems);
      if (taken.some((item) => item.pickedAt)) throw new RefundRefused('A card has another refund already');

      const now = this.clock.now();
      const gone = { id: { in: [...dropped, ...taken].map((item) => item.id) } };
      await releaseCards(tx, gone, now);
      await tx.refundItem.deleteMany({ where: gone });
      for (const card of added) {
        await tx.refundItem.create({ data: { refundCaseId: refundId, esimUnitId: card.id, activeUnitId: card.id } });
      }
      await tx.refundItem.updateMany({ where: { refundCaseId: refundId, ...active }, data: { pickedAt: now } });
      for (const item of taken) {
        const { sellerSku } = added.find((card) => card.id === item.esimUnitId)!.orderItem;
        await this.guess(tx, order.id, item.refundCaseId, sellerSku, 1);
      }
      await this.settleCards(tx, order.id);
    });
  }

  private async follow(tx: Prisma.TransactionClient, order: OrderWithItems, refund: ChannelRefund): Promise<void> {
    const now = this.clock.now();
    const where = { orderId: order.id, externalRefundId: refund.externalRefundId };
    const found = await tx.refundCase.findUnique({ where: { orderId_externalRefundId: where } });
    // A request read in an older answer, which the platform has since answered as another refund: that one is it.
    const answered = { orderId: order.id, replacedRefundId: refund.externalRefundId };
    if (!found && (await tx.refundCase.findUnique({ where: { orderId_replacedRefundId: answered } }))) return;
    if (found && refund.replaces) {
      if (found.replacedRefundId === null) await tx.refundCase.update({ where: { id: found.id }, data: { replacedRefundId: refund.replaces } });
      await this.endReplaced(tx, order.id, found.id, refund.replaces, refund.externalRefundId, now);
    }
    const saved = found ?? (await this.renameReplaced(tx, order.id, refund));
    // A platform that leaves the total out has not changed it.
    const total = refund.totalMyr ?? saved?.buyerRefundMyr ?? null;
    const said = { status: refund.status, reason: refund.reason, buyerRefundMyr: total };
    const approvedTotalChanged = saved?.status === 'APPROVED' && refund.status === 'APPROVED' && saved.buyerRefundMyr?.toFixed(2) !== total?.toFixed(2);
    if (order.cancelledAt) {
      // Cancelling refunded every card and reopened the money once: only a total that changes counts.
      if (approvedTotalChanged) {
        await tx.refundCase.update({ where: { id: saved.id }, data: { buyerRefundMyr: total, totalChangedAt: now } });
        await reopenSettlement(tx, order.id);
      }
      return;
    }
    if (refund.status === 'APPROVED' && (saved?.status !== 'APPROVED' || approvedTotalChanged)) await reopenSettlement(tx, order.id);
    if (!saved) {
      const decidedAt = refund.status === 'REQUESTED' ? null : now;
      const { id } = await tx.refundCase.create({
        data: { ...where, ...said, replacedRefundId: refund.replaces ?? null, requestedAt: refund.requestedAt, decidedAt },
      });
      if (refund.status !== 'REJECTED') await this.hold(tx, order, id, refund, false);
      return;
    }

    if (saved.status === 'APPROVED' && refund.status === 'REJECTED') {
      await flagForReview(tx, order.id, `Refund ${refund.externalRefundId} was approved, and is now reported as rejected`);
    }
    if (!comesAfter(saved.status, refund.status)) return;
    const decidedAt = saved.status === refund.status ? saved.decidedAt : now;
    const totalChangedAt = approvedTotalChanged ? now : saved.totalChangedAt;
    const followed = await tx.refundCase.updateMany({ where: { id: saved.id, status: saved.status }, data: { ...said, decidedAt, totalChangedAt } });
    if (followed.count === 0) return;
    if (refund.status === 'REJECTED') await releaseCards(tx, { refundCaseId: saved.id }, now);
    else await this.hold(tx, order, saved.id, refund, saved.status === 'APPROVED');
  }

  /** Gives the refund this one replaces this one's id, with the cards it holds, and returns it. */
  private async renameReplaced(tx: Prisma.TransactionClient, orderId: string, refund: ChannelRefund) {
    if (!refund.replaces) return null;
    const earlier = await tx.refundCase.findUnique({ where: { orderId_externalRefundId: { orderId, externalRefundId: refund.replaces } } });
    if (!earlier) return null;
    return tx.refundCase.update({ where: { id: earlier.id }, data: { externalRefundId: refund.externalRefundId, replacedRefundId: refund.replaces } });
  }

  /**
   * The request this refund carries on, saved apart while still open, as when this refund came
   * first: it has its answer, and lets go of the card it holds. A card an admin confirmed for it
   * is the one this refund is for: it takes that card, and lets go of the one it guessed.
   */
  private async endReplaced(tx: Prisma.TransactionClient, orderId: string, refundId: string, replaces: string, answeredAs: string, now: Date) {
    const earlier = await tx.refundCase.findUnique({ where: { orderId_externalRefundId: { orderId, externalRefundId: replaces } } });
    if (!earlier || earlier.id === refundId || earlier.status !== 'REQUESTED') return;
    const confirmed = await tx.refundItem.findMany({ where: { refundCaseId: earlier.id, ...active, pickedAt: { not: null } } });
    if (confirmed.length > 0) {
      // A Lazada request and its item refund are each for one card.
      const guessed = { refundCaseId: refundId, ...active, pickedAt: null };
      await releaseCards(tx, guessed, now);
      await tx.refundItem.deleteMany({ where: guessed });
      await tx.refundItem.updateMany({ where: { id: { in: confirmed.map((item) => item.id) } }, data: { refundCaseId: refundId } });
    }
    const ended = await tx.refundCase.updateMany({
      where: { id: earlier.id, status: 'REQUESTED' },
      data: { status: 'REJECTED', reason: `Refunded once, as ${answeredAs}`, decidedAt: now },
    });
    if (ended.count > 0) await releaseCards(tx, { refundCaseId: earlier.id }, now);
  }

  /**
   * Holds as many cards of each SKU as the refund is for. Those held already stay; when there are
   * too many, only those stopped for good do, and the rest are guessed again.
   */
  private async hold(
    tx: Prisma.TransactionClient,
    order: OrderWithItems,
    refundCaseId: string,
    refund: ChannelRefund,
    wasApproved: boolean,
  ): Promise<void> {
    let missing = false;
    const wanted = new Map(order.items.map((item) => [item.sellerSku, 0]));
    for (const { externalItemId, quantity } of refund.items) {
      const item = order.items.find((i) => i.externalItemId === externalItemId);
      if (item) wanted.set(item.sellerSku, wanted.get(item.sellerSku)! + quantity);
      else missing = true;
    }
    for (const [sellerSku, quantity] of wanted) {
      const ofSku = { refundCaseId, esimUnit: { orderItem: { sellerSku } } };
      const held = await tx.refundItem.findMany({ where: { ...ofSku, ...active } });
      if (held.length === quantity) continue;
      const kept = held.length < quantity ? held : held.filter((item) => wasApproved && item.pickedAt);
      const rest = { ...ofSku, id: { notIn: kept.map((item) => item.id) } };
      await releaseCards(tx, rest, this.clock.now());
      await tx.refundItem.deleteMany({ where: rest });
      const needed = quantity - kept.length;
      if ((await this.guess(tx, order.id, refundCaseId, sellerSku, needed)) < needed) missing = true;
    }
    if (missing) await flagForReview(tx, order.id, `Refund ${refund.externalRefundId} is for cards this order does not have`);
  }

  /** Holds this many cards of a SKU, those that cost us least. Returns how many there were. */
  private async guess(
    tx: Prisma.TransactionClient,
    orderId: string,
    refundCaseId: string,
    sellerSku: string,
    count: number,
  ): Promise<number> {
    const free = await tx.esimUnit.findMany({
      where: { orderItem: { orderId, sellerSku }, ...noRefund },
      include: { orderItem: true },
    });
    const cheapest = free
      .sort((a, b) => loss(a) - loss(b) || inOrder(a, b))
      .slice(0, Math.max(count, 0));
    await tx.refundItem.createMany({
      data: cheapest.map(({ id }) => ({ refundCaseId, esimUnitId: id, activeUnitId: id })),
    });
    return cheapest.length;
  }

  /**
   * After any change: refunds without a choice are certain of their cards, the cards of approved
   * ones that are certain stop for good, and every refund's total is shared out over its cards.
   */
  private async settleCards(tx: Prisma.TransactionClient, orderId: string): Promise<void> {
    const cards = await tx.esimUnit.findMany({
      where: { orderItem: { orderId } },
      include: { orderItem: true, refundItems: { where: active, include: { refundCase: true } } },
    });
    const refunded = cards.sort(inOrder).flatMap((card) => card.refundItems.map((item) => ({ ...item, card })));

    for (const item of refunded) {
      const same = cards.filter((card) => card.orderItem.sellerSku === item.card.orderItem.sellerSku);
      const others = same.map((card) => card.refundItems[0]).filter((other) => other?.refundCaseId !== item.refundCaseId);
      // No choice: the others are refunded for good already, or every card of the SKU is approved.
      const noChoice =
        others.every((other) => other?.refundCase.status === 'APPROVED' && other.pickedAt) ||
        same.every((card) => card.refundItems[0]?.refundCase.status === 'APPROVED');
      if (!item.pickedAt && noChoice) {
        item.pickedAt = this.clock.now();
        await tx.refundItem.update({ where: { id: item.id }, data: { pickedAt: item.pickedAt } });
      }
      if (item.pickedAt && item.refundCase.status === 'APPROVED') await stopCard(tx, item.esimUnitId);
    }

    for (const refundCaseId of new Set(refunded.map((item) => item.refundCaseId))) {
      const items = refunded.filter((item) => item.refundCaseId === refundCaseId);
      const total = items[0]!.refundCase.buyerRefundMyr;
      const parts = total && splitMoney(total, items.map((item) => item.card.orderItem.unitPriceMyr));
      for (const [index, { id }] of items.entries()) {
        await tx.refundItem.update({ where: { id }, data: { buyerRefundMyr: parts ? parts[index]! : null } });
      }
    }
  }
}

type OrderWithItems = Order & { items: OrderItem[] };
type CardOfItem = EsimUnit & { orderItem: OrderItem };

/**
 * Whether a platform can say this after that: an approval is final, and a rejection gives way to
 * an approval only. Anything else was read before what we have.
 */
function comesAfter(saved: RefundStatus, said: RefundStatus): boolean {
  return saved === said || saved === 'REQUESTED' || (saved === 'REJECTED' && said === 'APPROVED');
}

const inOrder = (a: CardOfItem, b: CardOfItem) => byItemId(a.orderItem, b.orderItem) || a.seq - b.seq;

/** The less a card's refund costs us, the lower. Usage is as the provider last told us. */
function loss(card: EsimUnit): number {
  if (card.status === 'QUEUED' || card.status === 'FAILED') return 0;
  if (card.status === 'PURCHASING') return 1;
  if (!card.deliveryStartedAt) return 2;
  if (!card.providerOrderStatus && !card.profileState) return 4; // nothing heard, so probably unused
  return { unused: 3, unclear: 5, used: 6 }[esimUsage(card.providerOrderStatus, card.profileState)];
}
