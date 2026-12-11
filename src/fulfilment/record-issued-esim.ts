import type { Prisma } from '../generated/prisma/client.js';
import type { IssuedEsim } from '../provider/provider-gateway.js';
import { cardRefund } from '../refunds/card-refund.js';
import { roundMoney } from '../shared/money.js';
import { lockAttempt } from './attempts.js';

/**
 * An attempt of ours bought an eSIM. Its cost is recorded first, whatever state the attempt or its
 * card is in; only then is the card decided. A card that has no eSIM and still wants one takes it,
 * and its other attempts stop counting for it; if its refund was approved meanwhile, only to be
 * refunded. Otherwise the eSIM is extra.
 */
export async function recordIssuedEsim(
  tx: Prisma.TransactionClient,
  where: Prisma.ProviderOrderWhereUniqueInput,
  providerOrderNo: string,
  esim: IssuedEsim,
  now: Date,
): Promise<void> {
  const attempt = await lockAttempt(tx, where);
  const card = await tx.esimUnit.findUniqueOrThrow({ where: { id: attempt.esimUnitId }, include: { orderItem: true } });

  // 1. The cost, once per attempt: the ref is unique.
  await tx.financeEntry.createMany({
    data: [
      {
        orderId: card.orderItem.orderId,
        esimUnitId: card.id,
        source: 'PROVIDER_COST',
        ref: `esim-cost:${attempt.id}`,
        label: 'eSIM cost',
        amount: attempt.netPriceUsd.neg(),
        currency: 'USD',
        fxRate: attempt.fxRate,
        amountMyr: roundMoney(attempt.netPriceUsd.times(attempt.fxRate)).neg(),
        occurredAt: now,
      },
    ],
    skipDuplicates: true,
  });
  // A failed or cancelled attempt can still turn out to have bought one.
  const issuedNow = await tx.providerOrder.updateMany({
    where: { id: attempt.id, status: { in: ['PENDING', 'SUBMITTED', 'FAILED', 'CANCELLED'] } },
    data: { status: 'ISSUED', providerOrderNo, nextRunAt: null },
  });
  if (issuedNow.count === 0) return; // this eSIM again: decided the first time

  // 2. The card.
  if (card.iccid === null && ['QUEUED', 'PURCHASING', 'FAILED'].includes(card.status)) {
    const others = { esimUnitId: card.id, id: { not: attempt.id } };
    // One never sent is simply not sent.
    await tx.providerOrder.updateMany({
      where: { ...others, status: 'PENDING', tries: 0 },
      data: { status: 'CANCELLED', activeUnitId: null, nextRunAt: null },
    });
    // One already sent may buy an eSIM too: it is still followed, and its eSIM will be extra.
    await tx.providerOrder.updateMany({
      where: { ...others, status: { in: ['PENDING', 'SUBMITTED'] } },
      data: { activeUnitId: null },
    });
    await tx.providerOrder.update({ where: { id: attempt.id }, data: { activeUnitId: card.id } });
    const taken = await tx.esimUnit.updateMany({
      where: { id: card.id, iccid: null, status: card.status },
      data: { status: (await cardRefund(tx, card.id)) === 'APPROVED' ? 'REFUNDED' : 'ISSUED', ...esim, issuedAt: now },
    });
    if (taken.count > 0) return;
  }
  // The card has an eSIM already, or no longer needs one: an admin asks the provider for the money.
  await tx.providerOrder.updateMany({
    where: { id: attempt.id, status: 'ISSUED' },
    data: { status: 'EXTRA', activeUnitId: null },
  });
}
