import { Injectable, type OnModuleInit } from '@nestjs/common';
import { BackgroundLoop, type BackgroundJob } from '../shared/background-loop.js';
import { Clock } from '../shared/clock.js';
import { Database } from '../shared/database.js';
import { Marketplaces } from '../channels/marketplace.js';
import { PricePublisher } from './price-publisher.js';

const EVERY_MS = 60_000;

/**
 * Publishes every listing whose planned prices or stock differ from what its buyers see, once a
 * minute, so that a channel refusing a push is not asked again every few seconds.
 */
@Injectable()
export class PricePublishJob implements BackgroundJob, OnModuleInit {
  readonly name = 'price publish';
  private nextRunAt = 0;

  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly publisher: PricePublisher,
    private readonly marketplaces: Marketplaces,
    private readonly loop: BackgroundLoop,
  ) {}

  onModuleInit(): void {
    this.loop.add(this);
  }

  async runOnce(): Promise<void> {
    const now = this.clock.now().getTime();
    if (now < this.nextRunAt) return;
    this.nextRunAt = now + EVERY_MS;
    const listings = await this.database.listing.findMany({ include: { shop: true }, orderBy: [{ shopId: 'asc' }, { code: 'asc' }] });
    const connected = new Map<string, boolean>();
    for (const { id, shop } of listings) {
      // A shop its seller has not authorized yet waits, and is on the to-do list.
      if (shop.channel !== 'WEBSITE' && !connected.has(shop.id)) connected.set(shop.id, await this.marketplaces.adapterFor(shop.channel).isConnected(shop));
      if (connected.get(shop.id) === false) continue;
      await this.publisher.publishPrices(id);
      await this.publisher.publishStock(id);
    }
  }
}
