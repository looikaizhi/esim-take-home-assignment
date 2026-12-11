import { Injectable, Logger } from '@nestjs/common';
import { Marketplaces } from '../channels/marketplace.js';
import { lockOrder } from '../orders/lock-order.js';
import { cardRefund } from '../refunds/card-refund.js';
import { Database } from '../shared/database.js';
import { deliverableCard } from './deliverable-card.js';

/** An admin asked to send again a card that must not be sent, or could not be. */
export class ResendRefused extends Error {}

@Injectable()
export class Resend {
  private readonly logger = new Logger(Resend.name);

  constructor(
    private readonly database: Database,
    private readonly marketplaces: Marketplaces,
  ) {}

  /** Sends a delivered card to its buyer again, for one who cannot find the message. */
  async card(cardId: string): Promise<void> {
    const { orderItem } = await this.database.esimUnit.findUniqueOrThrow({ where: { id: cardId }, include: { orderItem: true } });
    const { order, card } = await this.database.$transaction(async (tx) => {
      await lockOrder(tx, orderItem.orderId);
      const order = await tx.order.findUniqueOrThrow({
        where: { id: orderItem.orderId },
        include: { shop: true, items: { include: { units: true } } },
      });
      if (order.shop.channel === 'WEBSITE') throw new ResendRefused("A website card is on the buyer's order page: there is nothing to send");
      const unit = order.items.flatMap((item) => item.units).find((u) => u.id === cardId)!;
      if (unit.status !== 'DELIVERED') throw new ResendRefused('Only a delivered card can be sent again');
      if (await cardRefund(tx, cardId)) throw new ResendRefused('This card has a refund');
      return { order, card: await deliverableCard(tx, order.items, unit) };
    });
    if (!card) throw new Error(`Card ${cardId} is delivered, but has no eSIM`);
    try {
      await this.marketplaces.adapterFor(order.shop.channel).sendEsim(order.shop, order.externalOrderId, card);
    } catch (error) {
      // Only the error's name: a platform's error can repeat the message, QR code included.
      this.logger.error(`Sending card ${cardId} again failed (${error instanceof Error ? error.name : 'unknown'})`);
      throw new ResendRefused('The platform did not take it: try again later');
    }
  }
}
