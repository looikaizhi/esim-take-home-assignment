import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { planName } from '../catalog/listing-text.js';
import { Marketplaces, type DeliverableCard } from '../channels/marketplace.js';
import type { Shop } from '../generated/prisma/client.js';
import { cardLabels } from '../orders/card-labels.js';
import { lockOrder } from '../orders/lock-order.js';
import { cardRefund, noRefund } from '../refunds/card-refund.js';
import { BackgroundLoop, type BackgroundJob } from '../shared/background-loop.js';
import { Clock } from '../shared/clock.js';
import { Database } from '../shared/database.js';

/**
 * Delivers each card as soon as it is issued, then marks an order shipped once at least one card
 * is delivered and none is still to be bought or sent. A cancelled order is not delivered, nor is a
 * card with a refund.
 */
@Injectable()
export class DeliveryJob implements BackgroundJob, OnModuleInit {
  readonly name = 'delivery';
  private readonly logger = new Logger(DeliveryJob.name);

  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly marketplaces: Marketplaces,
    private readonly loop: BackgroundLoop,
  ) {}

  onModuleInit(): void {
    this.loop.add(this);
  }

  async runOnce(): Promise<void> {
    const issued = await this.database.esimUnit.findMany({
      where: { status: 'ISSUED', orderItem: { order: { cancelledAt: null } }, ...noRefund },
      select: { id: true, orderItem: { select: { order: { select: { id: true, shop: true } } } } },
    });
    for (const card of issued) {
      const { id: orderId, shop } = card.orderItem.order;
      try {
        await this.deliver(card.id, orderId, shop);
      } catch (error) {
        // Only the error's name: a platform's error can repeat the message, QR code included.
        this.logger.error(`Delivering card ${card.id} failed (${error instanceof Error ? error.name : 'unknown'})`);
      }
    }
    await this.markShipped();
  }

  /**
   * Decides under the order lock that the card can go, notes that sending has started, commits,
   * then sends. If the process dies while sending, the card is still ISSUED and the same card is
   * sent again, which is harmless; a refund meanwhile treats it as delivered.
   */
  private async deliver(cardId: string, orderId: string, shop: Shop): Promise<void> {
    const card = await this.database.$transaction(async (tx) => {
      await lockOrder(tx, orderId);
      const order = await tx.order.findUniqueOrThrow({
        where: { id: orderId },
        include: { items: { include: { units: true } } },
      });
      const unit = order.items.flatMap((item) => item.units).find((u) => u.id === cardId);
      if (order.cancelledAt || unit?.status !== 'ISSUED' || !unit.lpa || !unit.latestActivationAt) return null;
      if (await cardRefund(tx, cardId)) return null;
      const now = this.clock.now();
      if (shop.channel === 'WEBSITE') {
        // The website delivers by showing the card on the buyer's order page: nothing to send.
        await tx.esimUnit.update({ where: { id: cardId }, data: { status: 'DELIVERED', deliveryStartedAt: now, deliveredAt: now } });
        return null;
      }
      if (!unit.deliveryStartedAt) await tx.esimUnit.update({ where: { id: cardId }, data: { deliveryStartedAt: now } });
      const item = order.items.find((i) => i.id === unit.orderItemId)!;
      const product = item.productCode
        ? await tx.providerProduct.findUnique({ where: { productCode: item.productCode } })
        : null;
      const deliverable: DeliverableCard = {
        label: cardLabels(order.items).get(cardId)!,
        plan: product ? planName(product) : item.sellerSku,
        latestActivationAt: unit.latestActivationAt,
        lpa: unit.lpa,
      };
      return { deliverable, externalOrderId: order.externalOrderId };
    });
    if (!card) return;

    await this.marketplaces.adapterFor(shop.channel).sendEsim(shop, card.externalOrderId, card.deliverable);
    await this.database.$transaction(async (tx) => {
      await lockOrder(tx, orderId);
      await tx.esimUnit.updateMany({ where: { id: cardId, status: 'ISSUED' }, data: { status: 'DELIVERED', deliveredAt: this.clock.now() } });
    });
  }

  private async markShipped(): Promise<void> {
    const ready = await this.database.order.findMany({
      where: {
        shippedAt: null,
        cancelledAt: null,
        items: { some: { units: { some: { status: 'DELIVERED' } } } },
        NOT: { items: { some: { units: { some: { status: { in: ['QUEUED', 'PURCHASING', 'ISSUED', 'FAILED'] } } } } } },
      },
      include: { shop: true },
    });
    for (const order of ready) {
      try {
        if (order.shop.channel !== 'WEBSITE') {
          await this.marketplaces.adapterFor(order.shop.channel).markShipped(order.shop, order.externalOrderId);
        }
        await this.database.order.updateMany({ where: { id: order.id, shippedAt: null }, data: { shippedAt: this.clock.now() } });
      } catch (error) {
        this.logger.error(`Marking order ${order.id} shipped failed (${error instanceof Error ? error.name : 'unknown'})`);
      }
    }
  }
}
