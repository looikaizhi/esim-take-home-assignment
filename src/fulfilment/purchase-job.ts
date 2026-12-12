import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { ProviderOrder } from '../generated/prisma/client.js';
import { ProviderGateway, type CreateOrderResult } from '../provider/provider-gateway.js';
import { cardRefund, noRefund } from '../refunds/card-refund.js';
import { BackgroundLoop, type BackgroundJob } from '../shared/background-loop.js';
import { Clock } from '../shared/clock.js';
import { Database } from '../shared/database.js';
import { lockAttempt } from './attempts.js';
import { PurchaseOutcomes } from './purchase-outcomes.js';

const MINUTE = 60_000;
/** Calls with the same key whose answer we never got, before an admin decides. */
const MAX_UNKNOWN_TRIES = 10;

/**
 * Buys the cards whose attempt is due, one provider call per attempt, and asks the provider about
 * attempts it accepted 10 minutes ago without sending their eSIM.
 */
@Injectable()
export class PurchaseJob implements BackgroundJob, OnModuleInit {
  readonly name = 'purchase';

  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly provider: ProviderGateway,
    private readonly outcomes: PurchaseOutcomes,
    private readonly loop: BackgroundLoop,
  ) {}

  onModuleInit(): void {
    this.loop.add(this);
  }

  async runOnce(unitIds?: string[]): Promise<void> {
    const due = await this.database.providerOrder.findMany({
      where: {
        // Interactive runs advance only the selected checkout, never another order's retry.
        ...(unitIds && { esimUnitId: { in: unitIds } }),
        status: { in: ['PENDING', 'SUBMITTED'] },
        nextRunAt: { lte: this.clock.now() },
        // One not sent yet waits while its card has a refund; rejected, it is due again by itself.
        OR: [{ tries: { gt: 0 } }, { esimUnit: noRefund }],
      },
      orderBy: [{ nextRunAt: 'asc' }, { channelOrderNo: 'asc' }],
      select: { id: true, status: true },
      take: 50,
    });
    for (const attempt of due) {
      if (attempt.status === 'PENDING') await this.buy(attempt.id);
      else await this.lookUp(attempt.id);
    }
  }

  private async buy(id: string): Promise<void> {
    const claimed = await this.claim(id);
    if (!claimed) return;
    const { attempt, unwanted } = claimed;
    if (unwanted) return this.lookUpUnwanted(attempt);
    // Outside any transaction. The key was saved with the attempt, before this call.
    const answer = await this.provider.createOrder({
      productCode: attempt.productCode,
      channelOrderNo: attempt.channelOrderNo,
      idempotencyKey: attempt.idempotencyKey,
    });
    await this.save(attempt, answer);
  }

  /**
   * Moves the card to PURCHASING and the attempt's next run 2 minutes ahead, and commits: if the
   * process dies during the call, the attempt is due again by itself, with the same key. Returns
   * null when someone else took the attempt, or the card no longer needs buying. A card that is
   * unwanted, because it has a refund or an eSIM already, buys nothing more; an attempt already
   * sent comes back to be looked up, since an eSIM it bought must have its cost recorded.
   */
  private claim(id: string): Promise<{ attempt: ProviderOrder; unwanted: boolean } | null> {
    return this.database.$transaction(async (tx) => {
      const attempt = await lockAttempt(tx, { id });
      const now = this.clock.now();
      const refund = await cardRefund(tx, attempt.esimUnitId);
      if (refund && attempt.tries === 0) return null;
      const taken = await tx.providerOrder.updateMany({
        where: { id, status: 'PENDING', nextRunAt: { lte: now } },
        data: {
          nextRunAt: new Date(now.getTime() + 2 * MINUTE),
          tries: { increment: 1 },
          // Sent before and still PENDING: that call's answer was lost, so it may have bought.
          ...(attempt.tries > 0 ? { outcomeUnknown: true } : {}),
        },
      });
      if (taken.count === 0) return null;

      const card = await tx.esimUnit.updateMany({
        where: { id: attempt.esimUnitId, status: { in: ['QUEUED', 'PURCHASING'] } },
        data: { status: 'PURCHASING' },
      });
      const claimed = await tx.providerOrder.findUniqueOrThrow({ where: { id } });
      if (card.count === 0) {
        // The card has an eSIM from another try, or is no longer bought. Sent before, this one
        // is asked about: an eSIM it bought must have its cost recorded.
        if (attempt.tries > 0) return { attempt: claimed, unwanted: true };
        await tx.providerOrder.update({ where: { id }, data: { nextRunAt: null } });
        return null;
      }
      return { attempt: claimed, unwanted: refund !== null };
    });
  }

  /**
   * Asks about a purchase nobody wants any more. Sending it again, even with its own key, could
   * buy an eSIM that the first call never bought. Counts as a try, and an admin decides in the end.
   */
  private async lookUpUnwanted(attempt: ProviderOrder): Promise<void> {
    let found;
    try {
      found = await this.provider.findOrder(attempt.channelOrderNo);
    } catch {
      found = null; // cannot tell
    }
    if (found) return this.outcomes.found(attempt.id, found);
    if (attempt.tries >= MAX_UNKNOWN_TRIES) {
      await this.database.providerOrder.updateMany({ where: { id: attempt.id, status: 'PENDING' }, data: { nextRunAt: null } });
    }
  }

  private async save(attempt: ProviderOrder, answer: CreateOrderResult): Promise<void> {
    const pending = { id: attempt.id, status: 'PENDING' } as const;

    if (answer.kind === 'accepted') {
      const submitted = await this.database.providerOrder.updateMany({
        where: pending,
        // If no eSIM arrives by then, ask the provider about it.
        data: { status: 'SUBMITTED', providerOrderNo: answer.providerOrderNo, nextRunAt: this.minutesAhead(10) },
      });
      if (submitted.count === 0) {
        // The eSIM arrived first: its status stays, only the order number is new.
        await this.database.providerOrder.updateMany({
          where: { id: attempt.id, providerOrderNo: null },
          data: { providerOrderNo: answer.providerOrderNo },
        });
      }
      return;
    }

    if (answer.kind === 'rejected') {
      if (!attempt.outcomeUnknown) return this.outcomes.failed(attempt.id, answer.code);
      // An earlier call with this key may have bought it, and then a refusal is no proof: the
      // purchase itself may be what emptied the balance (4010). Ask the provider instead.
      return this.lookUpAfterRefusal(attempt, answer.code);
    }

    // It may have been bought: due again in 2 minutes with the same key, which the provider
    // promises never buys twice. After 10 such calls, an admin decides.
    await this.database.providerOrder.updateMany({
      where: pending,
      data: {
        outcomeUnknown: true,
        ...(attempt.tries >= MAX_UNKNOWN_TRIES ? { nextRunAt: null } : {}),
      },
    });
  }

  private async lookUpAfterRefusal(attempt: ProviderOrder, code: string): Promise<void> {
    const pending = { id: attempt.id, status: 'PENDING' } as const;
    let found;
    try {
      found = await this.provider.findOrder(attempt.channelOrderNo);
    } catch {
      // Cannot tell: due again in 2 minutes with the same key, as long as an unknown answer would be.
      await this.database.providerOrder.updateMany({
        where: pending,
        data: { failureCode: code, ...(attempt.tries >= MAX_UNKNOWN_TRIES ? { nextRunAt: null } : {}) },
      });
      return;
    }
    if (found) return this.outcomes.found(attempt.id, found);
    // Not found: maybe not bought, maybe not visible yet. Only an admin can say a new key is safe.
    await this.database.providerOrder.updateMany({ where: pending, data: { failureCode: code, nextRunAt: null } });
  }

  private async lookUp(id: string): Promise<void> {
    const taken = await this.database.providerOrder.updateMany({
      where: { id, status: 'SUBMITTED', nextRunAt: { lte: this.clock.now() } },
      data: { nextRunAt: this.minutesAhead(10) },
    });
    if (taken.count === 0) return;
    const attempt = await this.database.providerOrder.findUniqueOrThrow({ where: { id } });
    let found;
    try {
      found = await this.provider.findOrder(attempt.channelOrderNo);
    } catch {
      return; // asked again in 10 minutes
    }
    if (found?.esim) await this.outcomes.found(id, found);
  }

  private minutesAhead(minutes: number): Date {
    return new Date(this.clock.now().getTime() + minutes * MINUTE);
  }
}
