import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { parseProviderEvent } from '../provider/provider-events.js';
import { BackgroundLoop, type BackgroundJob } from '../shared/background-loop.js';
import { Clock } from '../shared/clock.js';
import { Config } from '../shared/config.js';
import { Database } from '../shared/database.js';
import { processDueEvents } from '../shared/inbound-events.js';
import { failAttempt } from './fail-attempt.js';
import { recordCardStatus } from './record-card-status.js';
import { recordIssuedEsim } from './record-issued-esim.js';

/** Acts on the provider's stored webhook events. */
@Injectable()
export class ProviderEventsJob implements BackgroundJob, OnModuleInit {
  readonly name = 'provider events';
  private readonly logger = new Logger(ProviderEventsJob.name);

  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly loop: BackgroundLoop,
  ) {}

  onModuleInit(): void {
    this.loop.add(this);
  }

  runOnce(): Promise<void> {
    return processDueEvents(this.database, this.clock, this.logger, ['PROVIDER'], async (event) => {
      const providerEvent = parseProviderEvent(event.payload);
      const notYet = await this.database.$transaction(async (tx) => {
        const now = this.clock.now();
        switch (providerEvent.kind) {
          case 'esim-issued':
            await recordIssuedEsim(tx, { idempotencyKey: providerEvent.idempotencyKey }, providerEvent.providerOrderNo, providerEvent.esim, now);
            return [];
          case 'issue-failed':
            // Final, even for a key whose earlier answer we never got.
            await failAttempt(tx, { idempotencyKey: providerEvent.idempotencyKey }, providerEvent.code, now, this.config.pricing.usdToMyr);
            return [];
          default:
            return recordCardStatus(tx, providerEvent.kind, providerEvent.changes);
        }
      });
      // The cards it is about that have their eSIMs keep what it says; the event comes again for the rest.
      if (notYet.length > 0) throw new Error(`No card has ICCID ${notYet.join(', ')} yet`);
    });
  }
}
