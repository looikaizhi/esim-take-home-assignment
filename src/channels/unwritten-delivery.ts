import type { Logger } from '@nestjs/common';
import type { Shop } from '../generated/prisma/client.js';
import type { DeliverableCard } from './marketplace.js';

/**
 * Sending an eSIM in a platform's chat, and marking its order shipped, as agreed are not written:
 * each platform's chat needs an approval of its own, and how an eSIM order ships is to be agreed
 * with each platform. This stands in for both on Shopee and Lazada, and logs ids only, never the
 * eSIM. The message to send is chatMessage's.
 */
export class UnwrittenDelivery {
  constructor(private readonly logger: Logger) {}

  sendEsim(shop: Shop, externalOrderId: string, card: DeliverableCard): void {
    this.logger.log(`Would send ${card.label} of order ${externalOrderId} in the chat of shop ${shop.code}`);
  }

  markShipped(shop: Shop, externalOrderId: string): void {
    this.logger.log(`Would mark order ${externalOrderId} of shop ${shop.code} shipped`);
  }
}
