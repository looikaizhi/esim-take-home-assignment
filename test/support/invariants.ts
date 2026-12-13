import request from 'supertest';
import { expect } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { logIn } from './admin.js';
import { runningApps } from './flow.js';

/** Checked after every business test. */
export async function assertInvariants(
  db: PrismaClient,
  provider: { sales: Map<string, { iccid: string; lpa: string }> },
): Promise<void> {
  // Every eSIM we paid for has exactly one cost row.
  const costs = await db.financeEntry.count({ where: { source: 'PROVIDER_COST' } });
  expect(costs, 'cost rows = eSIMs the provider sold').toBe(provider.sales.size);

  // Each eSIM is on at most one card, and every card's eSIM is one the provider sold.
  const cards = await db.esimUnit.findMany({ where: { iccid: { not: null } } });
  const sold = new Map([...provider.sales.values()].map((sale) => [sale.iccid, sale]));
  expect(new Set(cards.map((card) => card.iccid)).size, 'each ICCID on one card').toBe(cards.length);
  for (const card of cards) expect(sold.get(card.iccid!)?.lpa, `card ${card.id}`).toBe(card.lpa);

  // A card only for a paid order; none of a cancelled order is left unrefunded, nor anything left to buy one cancelled.
  expect(await db.esimUnit.count({ where: { orderItem: { order: { paidAt: null } } } }), 'cards of unpaid orders').toBe(0);
  const notRefunded = await db.esimUnit.count({
    where: {
      orderItem: { order: { paidAt: { not: null }, cancelledAt: { not: null } } },
      status: { not: 'CANCELLED' },
      refundItems: { none: { activeUnitId: { not: null }, refundCase: { status: 'APPROVED' } } },
    },
  });
  expect(notRefunded, 'cards of a cancelled order without an approved refund').toBe(0);
  // Never sent, so nothing to look up: a cancelled card has no such purchase left to make.
  const stillToBuy = await db.providerOrder.count({ where: { status: 'PENDING', tries: 0, nextRunAt: { not: null }, esimUnit: { status: 'CANCELLED' } } });
  expect(stillToBuy, 'purchases still due for cancelled cards').toBe(0);

  // An event is done, still to be tried, or given up after 20 tries: an admin's ignoring it stands, and none is lost.
  expect(await db.inboundEvent.count({ where: { processedAt: { not: null }, nextRunAt: { not: null } } }), 'events done and due').toBe(0);
  expect(await db.inboundEvent.count({ where: { processedAt: null, nextRunAt: null, tries: { lt: 20 } } }), 'events neither done nor due').toBe(0);

  // A refund an admin must confirm a card for offers one to confirm.
  for (const app of runningApps) {
    const admin = await logIn(app);
    for (let page = 1; ; page++) {
      const { refunds, total } = (await admin.get(`refunds?show=all&page=${page}`).expect(200)).body as {
        refunds: { id: string; needs: string | null; choices: unknown[] }[];
        total: number;
      };
      for (const refund of refunds) if (refund.needs === 'confirm-card') expect(refund.choices.length, `refund ${refund.id} offers a card`).toBeGreaterThan(0);
      if (refunds.length === 0 || page * 20 >= total) break;
    }
  }

  // No order page shows the QR code of a card that is not delivered, or is held or stopped.
  const hidden = await db.esimUnit.findMany({
    where: { lpa: { not: null }, OR: [{ status: { not: 'DELIVERED' } }, { refundItems: { some: { activeUnitId: { not: null } } } }] },
    include: { orderItem: { include: { order: true } } },
  });
  for (const app of runningApps) {
    for (const card of hidden) {
      const { pageToken } = card.orderItem.order;
      if (!pageToken) continue;
      const page = await request(app.getHttpServer()).get(`/orders/${pageToken}`).set('accept', 'application/json').expect(200);
      expect(page.text, `card ${card.id} is hidden`).not.toContain(card.lpa);
    }
  }

  // No admin page shows any QR code: an admin has no use for one.
  const lpas = cards.map((card) => card.lpa!);
  if (lpas.length === 0) return;
  const orders = await db.order.findMany({ select: { id: true } });
  for (const app of runningApps) {
    const admin = await logIn(app);
    for (const path of ['orders', 'refunds?show=all', 'provider-refunds', 'todo', ...orders.map(({ id }) => `orders/${id}`)]) {
      const page = await admin.get(path).expect(200);
      for (const lpa of lpas) expect(page.text, `/admin/api/${path}`).not.toContain(lpa);
    }
  }
}
