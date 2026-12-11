import { Injectable } from '@nestjs/common';
import type { EsimUnit, Prisma, ProviderOrder, RefundCase, RefundItem } from '../generated/prisma/client.js';
import { lockAttempt } from '../fulfilment/attempts.js';
import { lockOrder } from '../orders/lock-order.js';
import { Clock } from '../shared/clock.js';
import { Database } from '../shared/database.js';
import { roundMoney, type Decimal } from '../shared/money.js';
import { amountOrRefuse, RefundRefused } from './refund-refused.js';

export type ProviderRefundState = 'not requested' | 'waiting' | 'recorded';

/**
 * How far we are in getting the provider's money back for a refunded card: null when there is
 * nothing to ask for. "recorded" with 0 means that nothing came back.
 */
export function providerRefundState(
  item: RefundItem & { refundCase: RefundCase; esimUnit: EsimUnit },
): ProviderRefundState | null {
  if (item.refundCase.status !== 'APPROVED' || item.esimUnit.status !== 'REFUNDED') return null;
  if (item.providerRefundUsd !== null) return 'recorded';
  return item.providerRequestedAt ? 'waiting' : 'not requested';
}

/** The ledger row of what the provider credited for an extra eSIM. */
export const extraRefundRef = (attemptId: string) => `extra-refund:${attemptId}`;

/** eSIMs of these cards that we paid for in vain, and whose Provider Refund is not recorded yet. */
export function awaitedProviderRefunds(
  cards: (EsimUnit & { refundItems: (RefundItem & { refundCase: RefundCase })[]; attempts: ProviderOrder[] })[],
  ledger: { ref: string }[],
): AwaitedProviderRefund[] {
  return cards.flatMap((card) => {
    const refunded = card.refundItems.map((item) => providerRefundState({ ...item, esimUnit: card }));
    const extra = card.attempts
      .filter((attempt) => attempt.status === 'EXTRA' && !ledger.some((entry) => entry.ref === extraRefundRef(attempt.id)))
      .map((attempt) => (attempt.refundRequestedAt ? 'waiting' : 'not requested'));
    return [...refunded, ...extra].flatMap((state) =>
      state === null || state === 'recorded' ? [] : [{ cardId: card.id, state }],
    );
  });
}

export interface AwaitedProviderRefund {
  cardId: string;
  state: Exclude<ProviderRefundState, 'recorded'>;
}

/** The provider has no refund API: an admin asks by hand, and records here what came back. */
@Injectable()
export class ProviderRefunds {
  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
  ) {}

  /** The admin has asked the provider for the money. */
  markRequested(refundItemId: string): Promise<void> {
    return this.withCard(refundItemId, async (tx, item) => {
      await tx.refundItem.updateMany({
        where: { id: item.id, providerRequestedAt: null },
        data: { providerRequestedAt: this.clock.now() },
      });
    });
  }

  /** What the provider credited for the card, in USD; 0 when nothing. Again, to correct it. */
  async record(refundItemId: string, usd: string): Promise<void> {
    const amount = amountOrRefuse(usd);
    return this.withCard(refundItemId, async (tx, item, orderId) => {
      // The purchase whose eSIM the card has.
      const bought = await tx.providerOrder.findUniqueOrThrow({ where: { activeUnitId: item.esimUnitId } });
      const now = this.clock.now();
      await tx.refundItem.update({
        where: { id: item.id },
        data: {
          providerRefundUsd: amount,
          providerRefundedAt: now,
          providerRequestedAt: item.providerRequestedAt ?? now,
        },
      });
      await credit(tx, `provider-refund:${item.id}`, orderId, bought, amount, now);
    });
  }

  /** The admin has asked the provider for the money of an extra eSIM. */
  async markExtraRequested(attemptId: string): Promise<void> {
    const marked = await this.database.providerOrder.updateMany({
      where: { id: attemptId, status: 'EXTRA' },
      data: { refundRequestedAt: this.clock.now() },
    });
    if (marked.count === 0) throw new RefundRefused(`Attempt ${attemptId} bought no extra eSIM`);
  }

  /** What the provider credited for an extra eSIM: one bought that no card needed. Again, to correct it. */
  async recordExtra(attemptId: string, usd: string): Promise<void> {
    const amount = amountOrRefuse(usd);
    await this.database.$transaction(async (tx) => {
      const attempt = await lockAttempt(tx, { id: attemptId });
      if (attempt.status !== 'EXTRA') throw new RefundRefused(`Attempt ${attemptId} bought no extra eSIM`);
      const card = await tx.esimUnit.findUniqueOrThrow({ where: { id: attempt.esimUnitId }, include: { orderItem: true } });
      await credit(tx, extraRefundRef(attemptId), card.orderItem.orderId, attempt, amount, this.clock.now());
    });
  }

  private async withCard(
    refundItemId: string,
    act: (tx: Prisma.TransactionClient, item: RefundItem, orderId: string) => Promise<void>,
  ): Promise<void> {
    await this.database.$transaction(async (tx) => {
      const found = await tx.refundItem.findUniqueOrThrow({ where: { id: refundItemId }, include: { refundCase: true } });
      await lockOrder(tx, found.refundCase.orderId);
      const item = await tx.refundItem.findUniqueOrThrow({
        where: { id: refundItemId },
        include: { refundCase: true, esimUnit: true },
      });
      if (providerRefundState(item) === null) {
        throw new RefundRefused(`Card ${item.esimUnitId} was not bought, or its refund is not approved`);
      }
      await act(tx, item, found.refundCase.orderId);
    });
  }
}

/** The provider's money back for one purchase, at the rate of its cost. Again, it corrects the amount. */
async function credit(
  tx: Prisma.TransactionClient,
  ref: string,
  orderId: string,
  bought: ProviderOrder,
  amount: Decimal,
  now: Date,
): Promise<void> {
  const money = { amount, fxRate: bought.fxRate, amountMyr: roundMoney(amount.times(bought.fxRate)) };
  await tx.financeEntry.upsert({
    where: { ref },
    create: {
      ref,
      orderId,
      esimUnitId: bought.esimUnitId,
      source: 'PROVIDER_CREDIT',
      label: 'Provider Refund',
      currency: 'USD',
      occurredAt: now,
      ...money,
    },
    update: money,
  });
}
