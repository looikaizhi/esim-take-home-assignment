import type { Prisma, UnitStatus } from '../generated/prisma/client.js';
import { refusalOf } from '../provider/refusals.js';
import { cardRefund } from '../refunds/card-refund.js';
import type { Decimal } from '../shared/money.js';
import { createAttempt, lockAttempt } from './attempts.js';

const RETRY_AFTER_MINUTES = [5, 15, 30];

/**
 * The attempt certainly bought nothing. A temporary failure is retried with a new attempt and a
 * new key, after 5, 15 and 30 minutes; anything else leaves the card FAILED for an admin. An
 * attempt that is decided already stays as it is: a failure after the eSIM changes nothing.
 * A card whose refund was approved meanwhile is cancelled instead.
 * The three retries are a card's for good: after an admin retry, a 5044 leaves it FAILED again.
 */
export async function failAttempt(
  tx: Prisma.TransactionClient,
  where: Prisma.ProviderOrderWhereUniqueInput,
  code: string,
  now: Date,
  usdToMyr: Decimal,
): Promise<void> {
  const attempt = await lockAttempt(tx, where);
  const failed = await tx.providerOrder.updateMany({
    where: { id: attempt.id, status: { in: ['PENDING', 'SUBMITTED'] } },
    data: { status: 'FAILED', failureCode: code, activeUnitId: null, nextRunAt: null },
  });
  if (failed.count === 0) return;

  const waiting = { id: attempt.esimUnitId, status: { in: ['PURCHASING', 'QUEUED'] as UnitStatus[] } };
  if ((await cardRefund(tx, attempt.esimUnitId)) === 'APPROVED') {
    await tx.esimUnit.updateMany({ where: waiting, data: { status: 'CANCELLED' } });
    return;
  }
  if (refusalOf(code) === 'temporary') {
    const failed = await tx.providerOrder.findMany({
      where: { esimUnitId: attempt.esimUnitId, status: 'FAILED' },
      select: { failureCode: true },
    });
    const failures = failed.filter((f) => refusalOf(f.failureCode) === 'temporary').length;
    const minutes = RETRY_AFTER_MINUTES[failures - 1];
    if (minutes !== undefined) {
      const queued = await tx.esimUnit.updateMany({ where: waiting, data: { status: 'QUEUED' } });
      if (queued.count > 0) {
        await createAttempt(tx, attempt.esimUnitId, attempt.productCode, usdToMyr, new Date(now.getTime() + minutes * 60_000));
      }
      return;
    }
  }
  await tx.esimUnit.updateMany({ where: waiting, data: { status: 'FAILED' } });
}
