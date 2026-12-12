import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { ProviderGateway } from '../provider/provider-gateway.js';
import { ENDED, IN_USE } from '../provider/usage.js';
import { BackgroundLoop, type BackgroundJob } from '../shared/background-loop.js';
import { Clock } from '../shared/clock.js';
import { Database } from '../shared/database.js';
import { CardUsage } from './card-usage.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const UNSUPPORTED = 'The provider cannot terminate this type of card';
const NOT_ALLOWED = 'The provider does not allow terminating this card now';

/** A buyer who saved the QR code can still use it: cards refunded for certain, and not ended yet. */
const stopped = {
  status: 'REFUNDED',
  terminatedAt: null,
  refundItems: { some: { refundCase: { status: 'APPROVED' }, pickedAt: { not: null } } },
} satisfies Prisma.EsimUnitWhereInput;

/**
 * Watches refunded cards: asks the provider about each once a day, and ends the plan of any that
 * is in use. One that cannot be ended keeps the reason in terminateError, for an admin.
 */
@Injectable()
export class StoppedCardsJob implements BackgroundJob, OnModuleInit {
  readonly name = 'stopped cards';
  private readonly logger = new Logger(StoppedCardsJob.name);
  private nextRunAt = 0;
  private nextCheckAt = 0;

  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly provider: ProviderGateway,
    private readonly usage: CardUsage,
    private readonly loop: BackgroundLoop,
  ) {}

  onModuleInit(): void {
    this.loop.add(this);
  }

  /** At most once a minute, so that a provider that is down is not asked every few seconds. */
  async runOnce(): Promise<void> {
    const now = this.clock.now().getTime();
    if (now < this.nextRunAt) return;
    this.nextRunAt = now + MINUTE;
    const daily = now >= this.nextCheckAt;
    if (daily) {
      this.nextCheckAt = now + ((await this.checkAll()) ? DAY : HOUR);
    }
    await this.terminateInUse(daily);
  }

  /**
   * Stops at the first card the provider cannot be asked about, and returns false: every job waits
   * for this one, and asking about the rest would only take as long again for each.
   */
  private async checkAll(): Promise<boolean> {
    const cards = await this.database.esimUnit.findMany({
      where: { ...stopped, OR: [{ providerOrderStatus: null }, { providerOrderStatus: { notIn: ENDED } }] },
      select: { id: true },
    });
    for (const card of cards) {
      try {
        await this.usage.check(card.id);
      } catch (error) {
        this.logger.error(`Checking card ${card.id} failed (${error instanceof Error ? error.name : 'unknown'})`);
        return false;
      }
    }
    return true;
  }

  /** A refusal is tried again once a day, unless the provider can never do it. */
  async terminateInUse(daily: boolean, unitIds?: string[]): Promise<void> {
    const cards = await this.database.esimUnit.findMany({
      where: {
        ...stopped,
        ...(unitIds && { id: { in: unitIds } }),
        providerOrderStatus: IN_USE,
        OR: [{ terminateError: null }, ...(daily ? [{ terminateError: NOT_ALLOWED }] : [])],
      },
      include: { attempts: true },
    });
    for (const card of cards) {
      const attempt = card.attempts.find((a) => a.activeUnitId === card.id);
      if (!attempt?.providerOrderNo || !card.iccid) continue;
      try {
        const result = await this.provider.terminate(attempt.providerOrderNo, card.iccid);
        await this.database.esimUnit.update({
          where: { id: card.id },
          data:
            result === 'done'
              ? { terminatedAt: this.clock.now(), terminateError: null }
              : { terminateError: result === 'unsupported' ? UNSUPPORTED : NOT_ALLOWED },
        });
      } catch (error) {
        this.logger.error(`Terminating card ${card.id} failed (${error instanceof Error ? error.name : 'unknown'})`);
      }
    }
  }
}
