import { Injectable, type OnModuleInit } from '@nestjs/common';
import { BackgroundLoop, type BackgroundJob } from '../shared/background-loop.js';
import { Clock } from '../shared/clock.js';
import { Database } from '../shared/database.js';

/** Deletes buyers' details 90 days after their order was placed, as both platforms require. */
@Injectable()
export class BuyerDetailsPurgeJob implements BackgroundJob, OnModuleInit {
  readonly name = 'buyer details purge';

  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly loop: BackgroundLoop,
  ) {}

  onModuleInit(): void {
    this.loop.add(this);
  }

  async runOnce(): Promise<void> {
    await this.database.orderBuyerPii.deleteMany({ where: { purgeAfter: { lte: this.clock.now() } } });
  }
}
