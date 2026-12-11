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
