import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ProviderGateway } from '../provider/provider-gateway.js';
import { BackgroundLoop, type BackgroundJob } from '../shared/background-loop.js';
import { Clock } from '../shared/clock.js';
import { Config } from '../shared/config.js';
import { Database } from '../shared/database.js';
import { errorLine } from '../shared/error-line.js';
import { groupingRules } from './grouping-rules.js';
import { syncListings } from './sync-listings.js';

/** Brings our copy of the provider's catalogue up to date, then lists what is new. */
@Injectable()
export class ProductSync {
  constructor(
    private readonly database: Database,
    private readonly config: Config,
    private readonly provider: ProviderGateway,
  ) {}

  /**
   * Reads every page first: a list that fails halfway, or lists a product twice, changes nothing,
   * so a failed page can never take products off sale. Then costs are updated, a product the
   * provider no longer sells goes out of stock (its listing stays), and one that is back returns.
   * New products are listed even where a listing's prices would then break its channel's limit:
   * that listing alone stops publishing, and the admin is told.
   */
  async run(): Promise<void> {
    const products = await this.provider.listProducts();
    // Taken at its word, an empty list would take every product off sale.
    if (products.length === 0) throw new Error('The provider listed no product: nothing was changed');
    // As many rows as it said, one of them twice: another is missing, and would go off sale.
    if (new Set(products.map((p) => p.productCode)).size !== products.length) {
      throw new Error('The provider listed a product twice, so another may be missing: nothing was changed');
    }
    await this.database.$transaction(
      async (tx) => {
        for (const { productCode, ...product } of products) {
          await tx.providerProduct.upsert({
            where: { productCode },
            create: { productCode, ...product, active: true },
            update: { ...product, active: true },
          });
        }
        await tx.providerProduct.updateMany({
          where: { productCode: { notIn: products.map((p) => p.productCode) } },
          data: { active: false },
        });
      },
      { timeout: 60_000 },
    );
    const shops = await this.database.shop.findMany({ orderBy: { code: 'asc' } });
    await this.database.$transaction(
      async (tx) => {
        for (const shop of shops) {
          await syncListings(tx, shop.code, groupingRules[shop.channel], this.config.pricing, { checkPrices: false });
        }
      },
      { timeout: 60_000 },
    );
  }
}

const DAY = 24 * 60 * 60 * 1000;
const RETRY_AFTER_FAILURE = 60 * 60 * 1000;

/** Runs the product sync once a day, and an hour after a failed one. */
@Injectable()
export class ProductSyncJob implements BackgroundJob, OnModuleInit {
  readonly name = 'product sync';
  private readonly logger = new Logger(ProductSyncJob.name);
  private nextRunAt = 0; // at the start
  /** Why the last run failed, for an admin; null when it did not. */
  failure: string | null = null;

  constructor(
    private readonly sync: ProductSync,
    private readonly clock: Clock,
    private readonly loop: BackgroundLoop,
  ) {}

  onModuleInit(): void {
    this.loop.add(this);
  }

  async runOnce(): Promise<void> {
    if (this.clock.now().getTime() >= this.nextRunAt) await this.runNow();
  }

  async runNow(): Promise<void> {
    const now = this.clock.now().getTime();
    try {
      await this.sync.run();
      this.nextRunAt = now + DAY;
      this.failure = null;
    } catch (error) {
      this.nextRunAt = now + RETRY_AFTER_FAILURE;
      this.failure = errorLine(error);
      this.logger.error(`Product sync failed (${error instanceof Error ? error.name : 'unknown'})`);
    }
  }
}
