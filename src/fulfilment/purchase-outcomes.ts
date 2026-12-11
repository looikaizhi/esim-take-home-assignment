import { Injectable } from '@nestjs/common';
import type { FoundOrder } from '../provider/provider-gateway.js';
import { Clock } from '../shared/clock.js';
import { Config } from '../shared/config.js';
import { Database } from '../shared/database.js';
import { failAttempt } from './fail-attempt.js';
import { recordIssuedEsim } from './record-issued-esim.js';

const MINUTE = 60_000;

/** What the provider told us about an attempt, saved. */
@Injectable()
export class PurchaseOutcomes {
  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly config: Config,
  ) {}

  /** Certainly not bought. */
  failed(attemptId: string, code: string): Promise<void> {
    return this.database.$transaction((tx) =>
      failAttempt(tx, { id: attemptId }, code, this.clock.now(), this.config.pricing.usdToMyr),
    );
  }

  /** The provider has the order: with its eSIM, or still preparing it. */
  async found(attemptId: string, found: FoundOrder): Promise<void> {
    const now = this.clock.now();
    if (found.esim) {
      const esim = found.esim;
      await this.database.$transaction((tx) => recordIssuedEsim(tx, { id: attemptId }, found.providerOrderNo, esim, now));
      return;
    }
    await this.database.providerOrder.updateMany({
      where: { id: attemptId, status: { in: ['PENDING', 'SUBMITTED'] } },
      data: { status: 'SUBMITTED', providerOrderNo: found.providerOrderNo, nextRunAt: new Date(now.getTime() + 10 * MINUTE) },
    });
  }
}
