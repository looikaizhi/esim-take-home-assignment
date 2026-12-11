import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { InboundEvent } from '../generated/prisma/client.js';
import { parseProviderEvent } from '../provider/provider-events.js';
import { BackgroundLoop, type BackgroundJob } from '../shared/background-loop.js';
import { Clock } from '../shared/clock.js';
import { Config } from '../shared/config.js';
import { Database } from '../shared/database.js';
import { failAttempt } from './fail-attempt.js';
import { recordIssuedEsim } from './record-issued-esim.js';

const MINUTE = 60_000;
const GIVE_UP_AFTER = 20;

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

  async runOnce(): Promise<void> {
    const due = await this.database.inboundEvent.findMany({
      where: { source: 'PROVIDER', nextRunAt: { lte: this.clock.now() } },
      orderBy: { receivedAt: 'asc' },
      take: 100,
    });
    for (const event of due) await this.handle(event);
  }

  private async handle(event: InboundEvent): Promise<void> {
    try {
      const providerEvent = parseProviderEvent(event.payload);
      if (providerEvent.kind === 'status-changed') {
        // Kept, not acted on: nothing handles status changes yet.
        await this.database.inboundEvent.update({
          where: { id: event.id },
          data: { nextRunAt: null, error: `${providerEvent.kind} is not handled yet` },
        });
        return;
      }
      await this.database.$transaction(async (tx) => {
        const now = this.clock.now();
        const attempt = { idempotencyKey: providerEvent.idempotencyKey };
        if (providerEvent.kind === 'esim-issued') {
          await recordIssuedEsim(tx, attempt, providerEvent.providerOrderNo, providerEvent.esim, now);
        } else {
          // Final, even for a key whose earlier answer we never got.
          await failAttempt(tx, attempt, providerEvent.code, now, this.config.pricing.usdToMyr);
        }
        await tx.inboundEvent.update({
          where: { id: event.id },
          data: { processedAt: this.clock.now(), nextRunAt: null, error: null, tries: { increment: 1 } },
        });
      });
    } catch (error) {
      this.logger.error(`Provider event ${event.id} failed`, error);
      const tries = event.tries + 1;
      await this.database.inboundEvent.update({
        where: { id: event.id },
        data: {
          tries,
          nextRunAt: tries >= GIVE_UP_AFTER ? null : new Date(this.clock.now().getTime() + tries * MINUTE),
          // The first line only: the rest of a database error can hold the values it was saving.
          error: error instanceof Error ? (error.message.trim().split('\n')[0] ?? error.name) : 'Unknown error',
        },
      });
    }
  }
}
