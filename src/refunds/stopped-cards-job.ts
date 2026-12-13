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

/** Cards in a row the provider cannot answer about, that mean it is down. */
const DOWN_AFTER = 3;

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
  /** Where the daily check goes on after it stopped for a provider that could not be asked. */
  private resumeAfter: string | null = null;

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
   * Asks about each card in turn. One the provider cannot answer about is left until tomorrow, and
   * the others go on. Three in a row mean the provider is down: it stops there, and returns false,
   * to go on after them in an hour, as every job waits for this one and the rest would only take
   * as long again. A card that keeps failing so is passed over, and never holds up the others.
   */
  private async checkAll(): Promise<boolean> {
    const cards = await this.database.esimUnit.findMany({
      where: {
        ...stopped,
        OR: [{ providerOrderStatus: null }, { providerOrderStatus: { notIn: ENDED } }],
        ...(this.resumeAfter && { id: { gt: this.resumeAfter } }),
      },
      orderBy: { id: 'asc' },
      select: { id: true },
    });
    let failedInARow = 0;
    for (const card of cards) {
      try {
        await this.usage.check(card.id);
        failedInARow = 0;
      } catch (error) {
        this.logger.error(`Checking card ${card.id} failed (${error instanceof Error ? error.name : 'unknown'})`);
        if (++failedInARow === DOWN_AFTER) {
          this.resumeAfter = card.id;
          return false;
        }
      }
    }
    this.resumeAfter = null;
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
