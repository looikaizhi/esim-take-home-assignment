import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { ProviderOrder } from '../generated/prisma/client.js';
import { lockOrder } from '../orders/lock-order.js';
import { ProviderGateway, type CreateOrderResult } from '../provider/provider-gateway.js';
import { BackgroundLoop, type BackgroundJob } from '../shared/background-loop.js';
import { Clock } from '../shared/clock.js';
import { Database } from '../shared/database.js';

const MINUTE = 60_000;

/** Buys the cards whose attempt is due, one provider call per attempt. */
@Injectable()
export class PurchaseJob implements BackgroundJob, OnModuleInit {
  readonly name = 'purchase';

  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly provider: ProviderGateway,
    private readonly loop: BackgroundLoop,
  ) {}

  onModuleInit(): void {
    this.loop.add(this);
  }

  async runOnce(): Promise<void> {
    const due = await this.database.providerOrder.findMany({
      where: { status: 'PENDING', nextRunAt: { lte: this.clock.now() } },
      orderBy: [{ nextRunAt: 'asc' }, { channelOrderNo: 'asc' }],
      select: { id: true },
      take: 50,
    });
    for (const { id } of due) await this.attempt(id);
  }

  private async attempt(id: string): Promise<void> {
    const attempt = await this.claim(id);
    if (!attempt) return;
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
   * null when someone else took the attempt, or the card no longer needs buying.
   */
  private claim(id: string): Promise<ProviderOrder | null> {
    return this.database.$transaction(async (tx) => {
      const attempt = await tx.providerOrder.findUniqueOrThrow({
        where: { id },
        include: { esimUnit: { include: { orderItem: true } } },
      });
      await lockOrder(tx, attempt.esimUnit.orderItem.orderId);
      const now = this.clock.now();

      const taken = await tx.providerOrder.updateMany({
        where: { id, status: 'PENDING', nextRunAt: { lte: now } },
        data: { nextRunAt: new Date(now.getTime() + 2 * MINUTE), tries: { increment: 1 } },
      });
      if (taken.count === 0) return null;

      const card = await tx.esimUnit.updateMany({
        where: { id: attempt.esimUnitId, status: { in: ['QUEUED', 'PURCHASING'] } },
        data: { status: 'PURCHASING' },
      });
      if (card.count === 0) {
        await tx.providerOrder.update({ where: { id }, data: { nextRunAt: null } });
        return null;
      }
      return attempt;
    });
  }

  private async save(attempt: ProviderOrder, answer: CreateOrderResult): Promise<void> {
    const now = this.clock.now();
    const pending = { id: attempt.id, status: 'PENDING' } as const;

    if (answer.kind === 'accepted') {
      const submitted = await this.database.providerOrder.updateMany({
        where: pending,
        // If no eSIM arrives by then, ask the provider about it.
        data: { status: 'SUBMITTED', providerOrderNo: answer.providerOrderNo, nextRunAt: new Date(now.getTime() + 10 * MINUTE) },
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

    // It may have been bought. The attempt is due again in 2 minutes, with the same key, which
    // the provider promises never buys twice. A rejection is handled the same way for now.
    await this.database.providerOrder.updateMany({
      where: pending,
      data: answer.kind === 'unknown' ? { outcomeUnknown: true } : { failureCode: answer.code },
    });
  }
}
