import { Injectable, type OnModuleInit } from '@nestjs/common';
import { lockOrder } from '../orders/lock-order.js';
import { BackgroundLoop, type BackgroundJob } from '../shared/background-loop.js';
import { Clock } from '../shared/clock.js';
import { Database } from '../shared/database.js';

/** Delivers each card as soon as it is issued. */
@Injectable()
export class DeliveryJob implements BackgroundJob, OnModuleInit {
  readonly name = 'delivery';

  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly loop: BackgroundLoop,
  ) {}

  onModuleInit(): void {
    this.loop.add(this);
  }

  async runOnce(): Promise<void> {
    const issued = await this.database.esimUnit.findMany({
      where: { status: 'ISSUED', orderItem: { order: { shop: { channel: 'WEBSITE' } } } },
      select: { id: true, orderItem: { select: { orderId: true } } },
    });
    for (const card of issued) {
      await this.database.$transaction(async (tx) => {
        await lockOrder(tx, card.orderItem.orderId);
        const now = this.clock.now();
        // The website delivers by showing the card on the buyer's order page: nothing to send.
        await tx.esimUnit.updateMany({
          where: { id: card.id, status: 'ISSUED' },
          data: { status: 'DELIVERED', deliveryStartedAt: now, deliveredAt: now },
        });
      });
    }
  }
}
