import { expect } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import type { FakeProvider } from './fake-provider.js';

/** Checked after every business test. */
export async function assertInvariants(db: PrismaClient, provider: FakeProvider): Promise<void> {
  // Every eSIM we paid for has exactly one cost row.
  const costs = await db.financeEntry.count({ where: { source: 'PROVIDER_COST' } });
  expect(costs, 'cost rows = eSIMs the provider sold').toBe(provider.sales.size);

  // Each eSIM is on at most one card, and every card's eSIM is one the provider sold.
  const cards = await db.esimUnit.findMany({ where: { iccid: { not: null } } });
  const sold = new Map([...provider.sales.values()].map((sale) => [sale.iccid, sale]));
  expect(new Set(cards.map((card) => card.iccid)).size, 'each ICCID on one card').toBe(cards.length);
  for (const card of cards) expect(sold.get(card.iccid!)?.lpa, `card ${card.id}`).toBe(card.lpa);
}
