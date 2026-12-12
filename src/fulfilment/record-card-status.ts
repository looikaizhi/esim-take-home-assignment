import type { Prisma } from '../generated/prisma/client.js';
import type { StatusChange } from '../provider/provider-events.js';

/**
 * Records what the provider says about a card's eSIM: its profile state or its order status. A
 * status older than the one recorded changes nothing. A card whose eSIM has not reached us yet
 * throws, so that the event is tried again later.
 */
export async function recordCardStatus(
  tx: Prisma.TransactionClient,
  kind: 'profile-changed' | 'order-status-changed',
  changes: StatusChange[],
): Promise<void> {
  for (const change of changes) {
    const card = await tx.esimUnit.findUnique({ where: { iccid: change.iccid } });
    if (!card) {
      const extra = await tx.providerOrder.findFirst({
        where: { OR: [{ iccid: change.iccid }, { providerOrderNo: { in: change.providerOrderNos } }], status: 'EXTRA' },
      });
      if (extra) continue; // an extra eSIM belongs to no card
      throw new Error(`No card has ICCID ${change.iccid} yet`);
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
}
