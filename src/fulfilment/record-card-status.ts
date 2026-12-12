import type { Prisma } from '../generated/prisma/client.js';
import type { StatusChange } from '../provider/provider-events.js';

/**
 * Records what the provider says about cards' eSIMs: their profile state or their order status. A
 * status older than the one recorded changes nothing, so recording one again is harmless. Returns
 * the ICCIDs of eSIMs that have not reached us yet, for the event to be tried again later.
 */
export async function recordCardStatus(
  tx: Prisma.TransactionClient,
  kind: 'profile-changed' | 'order-status-changed',
  changes: StatusChange[],
): Promise<string[]> {
  const notYet: string[] = [];
  for (const change of changes) {
    const card = await tx.esimUnit.findUnique({ where: { iccid: change.iccid } });
    if (!card) {
      const extra = await tx.providerOrder.findFirst({
        where: { OR: [{ iccid: change.iccid }, { providerOrderNo: { in: change.providerOrderNos } }], status: 'EXTRA' },
      });
      // An extra eSIM belongs to no card.
      if (!extra) notYet.push(change.iccid);
      continue;
    }
    if (kind === 'profile-changed') {
      await tx.esimUnit.updateMany({
        where: { id: card.id, OR: [{ profileStateAt: null }, { profileStateAt: { lte: change.at } }] },
        data: { profileState: change.value, profileStateAt: change.at },
      });
    } else {
      await tx.esimUnit.updateMany({
        where: { id: card.id, OR: [{ providerOrderStatusAt: null }, { providerOrderStatusAt: { lte: change.at } }] },
        data: { providerOrderStatus: change.value, providerOrderStatusAt: change.at },
      });
    }
  }
  return notYet;
}
