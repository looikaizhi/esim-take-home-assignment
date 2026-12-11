import type { Prisma } from '../generated/prisma/client.js';
import { lockOrder } from '../orders/lock-order.js';
import type { ProviderEvent } from '../provider/provider-events.js';
import { roundMoney } from '../shared/money.js';

type EsimIssued = Extract<ProviderEvent, { kind: 'esim-issued' }>;

/**
 * An eSIM was bought for one of our attempts. Its cost is recorded first, whatever state its card
 * is in; only then is the card decided: it takes the eSIM, or the eSIM is extra.
 */
export async function recordIssuedEsim(tx: Prisma.TransactionClient, issued: EsimIssued, now: Date): Promise<void> {
  const found = await tx.providerOrder.findUnique({
    where: { idempotencyKey: issued.idempotencyKey },
    include: { esimUnit: { include: { orderItem: true } } },
  });
  if (!found) throw new Error(`No purchase attempt has idempotency key ${issued.idempotencyKey}`);
  const orderId = found.esimUnit.orderItem.orderId;
  await lockOrder(tx, orderId);
  // Read again under the lock: it may have changed since.
  const attempt = await tx.providerOrder.findUniqueOrThrow({ where: { id: found.id } });

  // 1. The cost, once per attempt: the ref is unique.
  await tx.financeEntry.createMany({
    data: [
      {
        orderId,
        esimUnitId: attempt.esimUnitId,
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
  const issuedNow = await tx.providerOrder.updateMany({
    where: { id: attempt.id, status: { in: ['PENDING', 'SUBMITTED'] } },
    data: { status: 'ISSUED', providerOrderNo: issued.providerOrderNo, nextRunAt: null },
  });
  if (issuedNow.count === 0) return; // this eSIM again: the card was decided the first time

  // 2. The card.
  const card = await tx.esimUnit.findUniqueOrThrow({ where: { id: attempt.esimUnitId } });
  const taken =
    attempt.activeUnitId === card.id
      ? await tx.esimUnit.updateMany({
          where: { id: card.id, iccid: null, status: { in: ['QUEUED', 'PURCHASING', 'FAILED'] } },
          data: {
            status: 'ISSUED',
            iccid: issued.iccid,
            lpa: issued.lpa,
            imsi: issued.imsi,
            msisdn: issued.msisdn,
            latestActivationAt: issued.latestActivationAt,
            issuedAt: now,
          },
        })
      : { count: 0 };
  if (taken.count === 0) {
    // The card has an eSIM already, or no longer needs one: an admin asks the provider for the money.
    await tx.providerOrder.updateMany({
      where: { id: attempt.id, status: 'ISSUED' },
      data: { status: 'EXTRA', activeUnitId: null },
    });
  }
}
