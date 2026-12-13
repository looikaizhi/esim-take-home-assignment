import { createHash } from 'node:crypto';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { Shop } from '../generated/prisma/client.js';
import { flagForReview } from '../orders/flag-for-review.js';
import { OrderIntake } from '../orders/order-intake.js';
import type { ChannelRefund } from '../refunds/channel-refund.js';
import { ChannelRefunds } from '../refunds/channel-refunds.js';
import { BackgroundLoop, type BackgroundJob } from '../shared/background-loop.js';
import { Clock } from '../shared/clock.js';
import { Database } from '../shared/database.js';
import { processDueEvents } from '../shared/inbound-events.js';
import { Marketplaces } from './marketplace.js';

const POLL_EVERY_MS = 10 * 60_000;
const OVERLAP_MS = 10 * 60_000;

/**
 * Shopee and Lazada orders, and their refunds. A push only says that an order changed, and pushes
 * can be lost, so every 10 minutes we also ask each shop which orders changed. Either way the
 * order is read afresh.
 */
@Injectable()
export class MarketplaceOrders {
  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly marketplaces: Marketplaces,
    private readonly intake: OrderIntake,
    private readonly refunds: ChannelRefunds,
  ) {}

  /**
   * Stores "this order changed", for MarketplaceEventsJob: a push, or an order a poll could not
   * read. Throws when it cannot, so that the platform sends its push again.
   */
  async recordPush(shop: Shop, externalOrderId: string, rawBody: string): Promise<void> {
    if (shop.channel === 'WEBSITE') throw new Error('The website does not push');
    const now = this.clock.now();
    await this.database.inboundEvent.createMany({
      data: [
        {
          source: shop.channel,
          dedupKey: createHash('sha256').update(rawBody).digest('hex'),
          payload: { shopId: shop.id, externalOrderId },
          receivedAt: now,
          nextRunAt: now,
        },
      ],
      skipDuplicates: true,
    });
  }

  /**
   * Reads the order and its refunds as they are now, and saves both in one transaction, so that
   * nothing can buy a card between the two. Refunds that cannot be read hold up neither a new order
   * nor a cancellation: the order is saved alone, and its refunds are read again later. Unless
   * some of its items are cancelled: those are known only by their refunds, and must not be bought
   * meanwhile, so then the order waits too.
   */
  async sync(shop: Shop, externalOrderId: string): Promise<void> {
    const marketplace = this.marketplaces.adapterFor(shop.channel);
    const order = await marketplace.fetchOrder(shop, externalOrderId);
    if (!order) throw new Error(`Shop ${shop.code} has no order ${externalOrderId}`);
    // A paid order always has items: read without them, it is read again rather than kept as paid for nothing.
    if (order.status === 'PAID' && order.items.length === 0) throw new Error(`Order ${externalOrderId} of shop ${shop.code} came without its items`);
    let refunds: ChannelRefund[] = [];
    let refundsError: unknown = null;
    try {
      refunds = await marketplace.fetchRefunds(shop, externalOrderId);
    } catch (error) {
      if (order.status === 'PAID' && order.items.some((item) => item.cancelled)) throw error;
      refundsError = error;
    }
    const { order: saved, changedAfterPayment } = await this.intake.receive(shop, order, (tx, saved) => this.refunds.receive(tx, saved.id, refunds));
    if (changedAfterPayment) {
      const now = order.items.map((item) => `${item.quantity} x ${item.sku}`).join(', ');
      await flagForReview(this.database, saved.id, `Changed after payment, to ${now}: nothing was bought or refunded for it`);
    }
    if (refundsError) throw refundsError;
  }

  /**
   * Asks the shop for orders changed since 10 minutes before its last successful poll, so that
   * a stopped server catches up by itself; before its first, since 10 minutes before the first
   * try. Polls a shop at most every 10 minutes. An order it cannot read now is stored to be tried
   * again, like a push, and the others go on.
   */
  async poll(shop: Shop): Promise<void> {
    const now = this.clock.now();
    if (shop.lastPolledAt && now.getTime() - shop.lastPolledAt.getTime() < POLL_EVERY_MS) return;
    const from = shop.lastPolledAt ? new Date(shop.lastPolledAt.getTime() - OVERLAP_MS) : await this.firstPollFrom(shop, now);
    const changed = await this.marketplaces.adapterFor(shop.channel).listUpdatedOrders(shop, from, now);
    for (const externalOrderId of changed) {
      try {
        await this.sync(shop, externalOrderId);
      } catch {
        await this.recordPush(shop, externalOrderId, `poll ${shop.id} ${externalOrderId} ${now.toISOString()}`);
      }
    }
    await this.database.shop.update({ where: { id: shop.id }, data: { lastPolledAt: now } });
  }

  /** Where polls start until one succeeds: kept from the first try, so that failing ones lose nothing. */
  private async firstPollFrom(shop: Shop, now: Date): Promise<Date> {
    await this.database.shop.updateMany({ where: { id: shop.id, pollFrom: null }, data: { pollFrom: new Date(now.getTime() - OVERLAP_MS) } });
    return (await this.database.shop.findUniqueOrThrow({ where: { id: shop.id } })).pollFrom!;
  }
}

@Injectable()
export class MarketplacePollJob implements BackgroundJob, OnModuleInit {
  readonly name = 'marketplace poll';
  private readonly logger = new Logger(MarketplacePollJob.name);

  constructor(
    private readonly database: Database,
    private readonly orders: MarketplaceOrders,
    private readonly marketplaces: Marketplaces,
    private readonly loop: BackgroundLoop,
  ) {}

  onModuleInit(): void {
    this.loop.add(this);
  }

  async runOnce(): Promise<void> {
    const shops = await this.database.shop.findMany({ where: { channel: { in: ['SHOPEE', 'LAZADA'] } } });
    for (const shop of shops) {
      // One its seller has not authorized yet is on the to-do list instead.
      if (!(await this.marketplaces.adapterFor(shop.channel).isConnected(shop))) continue;
      try {
        await this.orders.poll(shop);
      } catch (error) {
        // Its window stays where it was, so the next poll covers this one too. Only the error's
        // name: a platform's error can carry a token or a buyer's details.
        this.logger.error(`Polling shop ${shop.code} failed (${error instanceof Error ? error.name : 'unknown'})`);
      }
    }
  }
}

/** Acts on stored pushes. */
@Injectable()
export class MarketplaceEventsJob implements BackgroundJob, OnModuleInit {
  readonly name = 'marketplace events';
  private readonly logger = new Logger(MarketplaceEventsJob.name);

  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly orders: MarketplaceOrders,
    private readonly marketplaces: Marketplaces,
    private readonly loop: BackgroundLoop,
  ) {}

  onModuleInit(): void {
    this.loop.add(this);
  }

  runOnce(): Promise<void> {
    return processDueEvents(this.database, this.clock, this.logger, ['SHOPEE', 'LAZADA'], async (event) => {
      const { shopId, externalOrderId } = event.payload as { shopId: string; externalOrderId: string };
      const shop = await this.database.shop.findUniqueOrThrow({ where: { id: shopId } });
      // It waits for its seller to authorize us again: the poll after that does not go back to it.
      if (!(await this.marketplaces.adapterFor(shop.channel).isConnected(shop))) return 'later';
      await this.orders.sync(shop, externalOrderId);
    });
  }
}
