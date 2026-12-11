import { Injectable } from '@nestjs/common';
import type { ProviderOrder } from '../generated/prisma/client.js';
import { lockOrder } from '../orders/lock-order.js';
import { ProviderGateway } from '../provider/provider-gateway.js';
import { refusalOf } from '../provider/refusals.js';
import { cardRefund } from '../refunds/card-refund.js';
import { Clock } from '../shared/clock.js';
import { Config } from '../shared/config.js';
import { Database } from '../shared/database.js';
import { createAttempt, lockAttempt } from './attempts.js';
import { failAttempt } from './fail-attempt.js';
import { PurchaseOutcomes } from './purchase-outcomes.js';

/** An admin asked for something the card's state does not allow. */
export class PurchaseRefused extends Error {}

/** An attempt that stopped with its result unknown: only an admin can find out. */
export function isWaitingForAdmin(attempt: ProviderOrder): boolean {
  return attempt.status === 'PENDING' && attempt.nextRunAt === null && attempt.outcomeUnknown;
}

/** What an admin can do about a purchase that is stuck. */
@Injectable()
export class PurchaseAdmin {
  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly provider: ProviderGateway,
    private readonly outcomes: PurchaseOutcomes,
  ) {}

  /** Buys a FAILED card again with a new key: the same product, or the one given. */
  retry(cardId: string, productCode?: string): Promise<void> {
    return this.database.$transaction(async (tx) => {
      const card = await tx.esimUnit.findUniqueOrThrow({
        where: { id: cardId },
        include: { orderItem: true, attempts: { orderBy: { attemptNo: 'desc' }, take: 1 } },
      });
      await lockOrder(tx, card.orderItem.orderId);
      if (await cardRefund(tx, cardId)) throw new PurchaseRefused(`Card ${cardId} has a refund: decide that first`);
      const queued = await tx.esimUnit.updateMany({ where: { id: cardId, status: 'FAILED' }, data: { status: 'QUEUED' } });
      if (queued.count === 0) {
        const { status } = await tx.esimUnit.findUniqueOrThrow({ where: { id: cardId } });
        throw new PurchaseRefused(`Card ${cardId} is ${status}: only a failed card can be retried`);
      }
      const product = productCode ?? card.attempts[0]?.productCode ?? card.orderItem.productCode;
      if (!product) throw new PurchaseRefused(`Card ${cardId} has no product: pick one`);
      await createAttempt(tx, cardId, product, this.config.pricing.usdToMyr, this.clock.now());
    });
  }

  /** Buys the cards of an item whose SKU we did not know, as the product the admin picked. */
  pickProduct(orderItemId: string, productCode: string): Promise<void> {
    return this.database.$transaction(async (tx) => {
      const item = await tx.orderItem.findUniqueOrThrow({ where: { id: orderItemId } });
      await lockOrder(tx, item.orderId);
      const order = await tx.order.findUniqueOrThrow({ where: { id: item.orderId } });
      if (!order.paidAt || order.cancelledAt) throw new PurchaseRefused(`Order ${order.id} is not paid, or is cancelled`);
      await tx.providerProduct.findUniqueOrThrow({ where: { productCode } });
      const picked = await tx.orderItem.updateMany({ where: { id: orderItemId, productCode: null }, data: { productCode } });
      if (picked.count === 0) throw new PurchaseRefused(`Item ${orderItemId} has a product already`);
      const cards = await tx.esimUnit.findMany({ where: { orderItemId, status: 'QUEUED', attempts: { none: {} } } });
      for (const card of cards) {
        await createAttempt(tx, card.id, productCode, this.config.pricing.usdToMyr, this.clock.now());
      }
    });
  }

  /** After a top-up: retries every card that failed because the balance was too low. Returns how many. */
  async retryAfterTopUp(): Promise<number> {
    const failed = await this.database.esimUnit.findMany({
      where: { status: 'FAILED' },
      include: { attempts: { orderBy: { attemptNo: 'desc' }, take: 1 } },
    });
    let retried = 0;
    for (const card of failed.filter((c) => refusalOf(c.attempts[0]?.failureCode ?? null) === 'low-balance')) {
      try {
        await this.retry(card.id);
        retried++;
      } catch (error) {
        if (!(error instanceof PurchaseRefused)) throw error; // changed meanwhile: leave it
      }
    }
    return retried;
  }

  /** Asks the provider about an attempt whose result is still unknown. */
  async lookUpAgain(attemptId: string): Promise<'found' | 'not found'> {
    const attempt = await this.database.providerOrder.findUniqueOrThrow({ where: { id: attemptId } });
    this.mustWait(attempt);
    const found = await this.provider.findOrder(attempt.channelOrderNo);
    if (!found) return 'not found';
    await this.outcomes.found(attemptId, found);
    return 'found';
  }

  /** The admin has checked with the provider: this attempt bought nothing. The card becomes FAILED. */
  confirmNotBought(attemptId: string): Promise<void> {
    return this.database.$transaction(async (tx) => {
      const attempt = await lockAttempt(tx, { id: attemptId });
      this.mustWait(attempt);
      // The refusal we did not trust is now confirmed, so it decides what happens next.
      const code = attempt.failureCode ?? 'NOT_AT_PROVIDER';
      await failAttempt(tx, { id: attemptId }, code, this.clock.now(), this.config.pricing.usdToMyr);
    });
  }

  private mustWait(attempt: ProviderOrder): void {
    // One the provider took is followed by itself, but an admin may know more.
    if (!isWaitingForAdmin(attempt) && attempt.status !== 'SUBMITTED') {
      throw new PurchaseRefused(`Attempt ${attempt.id} is not waiting for an admin`);
    }
  }
}
