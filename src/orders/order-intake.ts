import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma, type Order, type OrderItem, type Shop } from '../generated/prisma/client.js';
import { reopenSettlement } from '../finance/reopen-settlement.js';
import { recordWebsiteIncome } from '../finance/website-income.js';
import { createAttempt } from '../fulfilment/attempts.js';
import { cancelOrder } from '../refunds/cancel-order.js';
import { Clock } from '../shared/clock.js';
import { Config } from '../shared/config.js';
import { Database } from '../shared/database.js';
import type { Decimal } from '../shared/money.js';
import { Secrets } from '../shared/secrets.js';
import type { BuyerDetails, ChannelOrder } from './channel-order.js';
import { lockOrder } from './lock-order.js';
import { cardCount, MAX_CARDS_PER_ORDER } from './order-size.js';
import { flagForReview } from './flag-for-review.js';

export interface Received {
  order: Order;
  /** Paid already, and sent again with different items: nothing was bought or refunded for that. */
  changedAfterPayment: boolean;
}

/** What else is saved in the same transaction as the order, once it is. */
export type AlsoSaved = (tx: Prisma.TransactionClient, order: Order) => Promise<void>;

const KEEP_BUYER_DETAILS_MS = 90 * 24 * 60 * 60 * 1000;

/** When an order's buyer details are deleted: the purge job takes them once this has come. */
const purgeAfter = (placedAt: Date) => new Date(placedAt.getTime() + KEEP_BUYER_DETAILS_MS);

@Injectable()
export class OrderIntake {
  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly secrets: Secrets,
  ) {}

  /**
   * Saves what a channel reports about an order. An unpaid order is recorded only. Once paid, each
   * unit gets a card with its first purchase attempt and its idempotency key, so that the key
   * exists before the provider is ever called; a card whose SKU we do not know gets no attempt
   * until an admin picks its product. A cancelled order is refunded in full, and never buys again,
   * whatever arrives later.
   * A paid order whose items changed since buys and refunds nothing for the change: it comes back
   * with changedAfterPayment, for the caller to refuse or flag. On the website, any other change
   * counts too, another buyer included while we keep the first one's details; a platform may
   * adjust its amounts after payment.
   */
  async receive(shop: Shop, order: ChannelOrder, alsoInTransaction?: AlsoSaved): Promise<Received> {
    try {
      return await this.receiveOnce(shop, order, alsoInTransaction);
    } catch (error) {
      const sentTwiceAtOnce = error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
      if (!sentTwiceAtOnce) throw error;
      // The other one saved it: now it is an update. All of it rolled back, alsoInTransaction too, and runs again.
      return this.receiveOnce(shop, order, alsoInTransaction);
    }
  }

  private receiveOnce(shop: Shop, order: ChannelOrder, alsoInTransaction?: AlsoSaved): Promise<Received> {
    return this.database.$transaction(async (tx) => {
      const where = { shopId_externalOrderId: { shopId: shop.id, externalOrderId: order.externalOrderId } };
      const found = await tx.order.findUnique({ where });
      let received: Received;
      if (!found) {
        received = { order: await this.create(tx, shop, order), changedAfterPayment: false };
      } else {
        await lockOrder(tx, found.id);
        const saved = await tx.order.findUniqueOrThrow({ where, include: { items: true } });
        received = await this.update(tx, shop, saved, order);
      }
      await alsoInTransaction?.(tx, received.order);
      return received;
    });
  }

  private async create(tx: Prisma.TransactionClient, shop: Shop, order: ChannelOrder): Promise<Order> {
    const created = await tx.order.create({
      data: {
        shopId: shop.id,
        externalOrderId: order.externalOrderId,
        channelStatus: order.channelStatus,
        placedAt: order.placedAt,
        paidAt: this.paidAt(order),
        cancelledAt: order.status === 'CANCELLED' ? this.clock.now() : null,
        buyerPaidMyr: order.buyerPaidMyr,
        // Opens the buyer's order page. Random, so that knowing the order id is not enough.
        pageToken: shop.channel === 'WEBSITE' ? randomBytes(32).toString('base64url') : null,
        items: { create: await this.items(tx, shop, order) },
      },
      include: { items: true },
    });
    await this.keepBuyerDetails(tx, shop, created, order);
    if (order.status === 'PAID') await this.onPaid(tx, shop, created);
    if (order.status === 'CANCELLED' && created.paidAt) await this.paidThenCancelled(tx, shop, created);
    return created;
  }

  /**
   * Paid, and cancelled before we heard of its payment: a sale refunded in full, as one cancelled
   * later is. Its cards are refunded before anything could buy them, in this transaction.
   */
  private async paidThenCancelled(tx: Prisma.TransactionClient, shop: Shop, order: Order & { items: OrderItem[] }) {
    await lockOrder(tx, order.id);
    await this.onPaid(tx, shop, order);
    await cancelOrder(tx, order.id, this.clock.now());
  }

  private async update(
    tx: Prisma.TransactionClient,
    shop: Shop,
    saved: Order & { items: OrderItem[] },
    order: ChannelOrder,
  ): Promise<Received> {
    const unchanged = { order: saved, changedAfterPayment: false };
    if (saved.cancelledAt) return unchanged;
    const strict = shop.channel === 'WEBSITE';
    const changedAfterPayment =
      saved.paidAt !== null &&
      (shape(saved, saved.items, strict) !== shape({ ...order, paidAt: order.paidAt ?? saved.paidAt }, order.items.map(asSaved), strict) ||
        (strict && (await this.isAnotherBuyer(tx, shop, saved, order))));
    // The website's caller is refused then: what it sent is not the order we have, and none of it is kept.
    const refused = strict && changedAfterPayment;
    if (!refused) await this.keepBuyerDetails(tx, shop, saved, order);
    if (order.status === 'CANCELLED') {
      const now = this.clock.now();
      const cancelled = await tx.order.updateMany({
        where: { id: saved.id, cancelledAt: null },
        data: { cancelledAt: now, channelStatus: order.channelStatus },
      });
      if (cancelled.count === 0) return unchanged;
      if (!saved.paidAt && order.paidAt) {
        const updated = await this.replaceUnpaid(tx, shop, saved, order);
        await this.paidThenCancelled(tx, shop, updated);
        return { order: updated, changedAfterPayment: false };
      }
      await cancelOrder(tx, saved.id, now);
      await reopenSettlement(tx, saved.id);
      return unchanged;
    }
    if (!saved.paidAt) {
      const updated = await this.replaceUnpaid(tx, shop, saved, order);
      if (order.status === 'PAID') await this.onPaid(tx, shop, updated);
      return { order: updated, changedAfterPayment: false };
    }
    // Its status still follows the channel; its items, which decided what was bought, do not.
    if (saved.channelStatus !== order.channelStatus && !refused) {
      await tx.order.update({ where: { id: saved.id }, data: { channelStatus: order.channelStatus } });
    }
    return { order: saved, changedAfterPayment };
  }

  /** Unpaid, so nothing was bought yet: the order as it is now replaces what we had. */
  private async replaceUnpaid(tx: Prisma.TransactionClient, shop: Shop, saved: Order, order: ChannelOrder) {
    await tx.orderItem.deleteMany({ where: { orderId: saved.id } });
    return tx.order.update({
      where: { id: saved.id },
      data: {
        channelStatus: order.channelStatus,
        paidAt: this.paidAt(order),
        buyerPaidMyr: order.buyerPaidMyr,
        items: { create: await this.items(tx, shop, order) },
      },
      include: { items: true },
    });
  }

  /**
   * A paid order without a payment time from its channel counts as paid when we heard of it. A
   * cancelled one was paid if its channel says when it was: one to be paid on delivery was not.
   */
  private paidAt(order: ChannelOrder): Date | null {
    if (order.status === 'PAID') return order.paidAt ?? this.clock.now();
    return order.status === 'CANCELLED' ? order.paidAt : null;
  }

  /** Whether the order names a buyer other than the one we keep: not once their details are due to be deleted. */
  private async isAnotherBuyer(tx: Prisma.TransactionClient, shop: Shop, saved: Order, order: ChannelOrder): Promise<boolean> {
    if (!order.buyer || purgeAfter(saved.placedAt) <= this.clock.now()) return false;
    const kept = await tx.orderBuyerPii.findUnique({ where: { orderId: saved.id }, select: { buyerIdHash: true } });
    return kept?.buyerIdHash != null && kept.buyerIdHash !== this.secrets.hashBuyerId(shop.channel, order.buyer.id);
  }

  /**
   * The buyer's region, and their details, encrypted: once, when they first arrive. A platform can
   * hide them until the order is paid. Not once the order was placed 90 days ago, as they would be
   * deleted already: an order reported again then does not bring them back.
   */
  private async keepBuyerDetails(tx: Prisma.TransactionClient, shop: Shop, saved: Order, order: ChannelOrder) {
    if (!order.buyer || (await tx.orderBuyerPii.count({ where: { orderId: saved.id } })) > 0) return;
    if (purgeAfter(saved.placedAt) <= this.clock.now()) return;
    const buyerIdHash = this.secrets.hashBuyerId(shop.channel, order.buyer.id);
    await tx.order.update({
      where: { id: saved.id },
      data: { buyerRegion: order.buyer.region, buyerPii: { create: this.sealed(order.buyer, buyerIdHash, saved.placedAt) } },
    });
    await this.markRepeatBuyers(tx, shop, saved.id);
  }

  /**
   * Whether this order's buyer bought from this shop before: paid another order earlier, by
   * payment time, or at all while this one is unpaid. As an earlier sale can arrive after a later
   * one, a later order of theirs becomes a repeat buyer's too. Never the other way: an order whose
   * earlier ones had their buyer details deleted is still a repeat buyer's.
   */
  private async markRepeatBuyers(tx: Prisma.TransactionClient, shop: Shop, orderId: string) {
    const kept = await tx.orderBuyerPii.findUnique({ where: { orderId }, select: { buyerIdHash: true, order: { select: { paidAt: true } } } });
    if (!kept?.buyerIdHash) return;
    const paidAt = kept.order.paidAt;
    const buyers = { shopId: shop.id, id: { not: orderId }, buyerPii: { buyerIdHash: kept.buyerIdHash } };
    const before = paidAt
      ? { OR: [{ paidAt: { lt: paidAt } }, { paidAt, id: { lt: orderId } }] }
      : { paidAt: { not: null } };
    const repeat = (await tx.order.count({ where: { ...buyers, ...before } })) > 0;
    await tx.order.update({ where: { id: orderId }, data: { isRepeatBuyer: repeat } });
    if (!paidAt) return;
    await tx.order.updateMany({
      where: { ...buyers, isRepeatBuyer: false, OR: [{ paidAt: { gt: paidAt } }, { paidAt, id: { gt: orderId } }, { paidAt: null }] },
      data: { isRepeatBuyer: true },
    });
  }

  private async items(tx: Prisma.TransactionClient, shop: Shop, order: ChannelOrder) {
    const variations = await tx.listingVariation.findMany({
      where: { sku: { in: order.items.map((item) => item.sku) }, listing: { shopId: shop.id } },
    });
    const bySku = new Map(variations.map((variation) => [variation.sku, variation]));
    return order.items.map((item) => ({
      externalItemId: item.externalItemId,
      sellerSku: item.sku,
      listingVariationId: bySku.get(item.sku)?.id ?? null,
      productCode: bySku.get(item.sku)?.productCode ?? null,
      unitPriceMyr: item.unitPriceMyr,
      paidMyr: item.paidMyr ?? null,
      quantity: item.quantity,
    }));
  }

  /**
   * A card for each unit; and on the website, where we are the ones paid, the income. An order of
   * more eSIMs than an order may have gets none, for an admin to look at.
   */
  private async onPaid(tx: Prisma.TransactionClient, shop: Shop, order: Order & { items: OrderItem[] }): Promise<void> {
    await this.markRepeatBuyers(tx, shop, order.id);
    const count = cardCount(order.items);
    if (count > MAX_CARDS_PER_ORDER) {
      await flagForReview(tx, order.id, `It has ${count} eSIMs, more than the ${MAX_CARDS_PER_ORDER} an order may have: none is bought`);
      return;
    }
    if (shop.channel === 'WEBSITE') {
      const { id, buyerPaidMyr, paidAt } = order;
      if (!buyerPaidMyr || !paidAt) throw new Error(`Website order ${id} came without its payment`);
      await recordWebsiteIncome(tx, { id, paid: buyerPaidMyr, paidAt }, this.config.feeRates.WEBSITE);
    }
    const now = this.clock.now();
    for (const item of order.items) {
      const cards = await tx.esimUnit.createManyAndReturn({
        data: Array.from({ length: item.quantity }, (_, index) => ({ orderItemId: item.id, seq: index + 1 })),
      });
      if (!item.productCode) continue;
      for (const card of cards) await createAttempt(tx, card.id, item.productCode, this.config.pricing.usdToMyr, now);
    }
  }

  /** The buyer's details, encrypted, to be deleted 90 days after the order was placed. */
  private sealed(buyer: BuyerDetails, buyerIdHash: string, placedAt: Date) {
    const seal = (text: string | null) => (text === null ? null : this.secrets.encrypt(text));
    return {
      buyerIdHash,
      buyerIdEnc: seal(buyer.id),
      nameEnc: seal(buyer.name),
      phoneEnc: seal(buyer.phone),
      emailEnc: seal(buyer.email),
      keyVersion: this.secrets.keyVersion,
      purgeAfter: purgeAfter(placedAt),
    };
  }
}

const asSaved = (item: ChannelOrder['items'][number]) => ({
  externalItemId: item.externalItemId,
  sellerSku: item.sku,
  quantity: item.quantity,
  unitPriceMyr: item.unitPriceMyr,
});

/** What must not change once an order is paid: its items, and on the website everything else too (the buyer apart). */
function shape(
  order: { placedAt: Date; paidAt: Date | null; buyerPaidMyr: Decimal | null },
  items: { externalItemId: string; sellerSku: string; quantity: number; unitPriceMyr: Decimal }[],
  strict: boolean,
): string {
  return JSON.stringify({
    ...(strict
      ? { placedAt: order.placedAt.toISOString(), paidAt: order.paidAt?.toISOString() ?? null, paid: order.buyerPaidMyr?.toFixed(2) ?? null }
      : {}),
    items: items
      .map((i) => [i.externalItemId, i.sellerSku, i.quantity, i.unitPriceMyr.toFixed(2)])
      .sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)),
  });
}
