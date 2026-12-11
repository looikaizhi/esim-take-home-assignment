import type { PrismaClient } from '../../src/generated/prisma/client.js';
import type { ChannelOrder } from '../../src/orders/channel-order.js';
import type { ProviderGateway } from '../../src/provider/provider-gateway.js';
import type { ChannelRefund } from '../../src/refunds/channel-refund.js';
import { Decimal } from '../../src/shared/money.js';
import { startFlow } from './flow.js';

export const buyer = { id: 'buyer-1', name: 'Siti binti Ahmad', phone: '+60123456789', email: 'siti@example.com', region: 'Selangor' };

/** A paid order as a marketplace reports it: two cards. Seed with seedChina. */
export const paid = (change: Partial<ChannelOrder> = {}): ChannelOrder => ({
  externalOrderId: '260115ABC',
  status: 'PAID',
  channelStatus: 'READY_TO_SHIP',
  placedAt: new Date('2026-01-15T03:58:00Z'),
  paidAt: new Date('2026-01-15T03:59:00Z'),
  buyerPaidMyr: new Decimal('29.76'),
  items: [{ externalItemId: '1', sku: 'SP1-CN-DAY-1GB-03D', quantity: 2, unitPriceMyr: new Decimal('14.88') }],
  buyer,
  ...change,
});
export const unpaid = (change: Partial<ChannelOrder> = {}) =>
  paid({ status: 'UNPAID', channelStatus: 'UNPAID', paidAt: null, ...change });

/** The application, with Shopee and Lazada at hand. */
export async function startMarketplace(db: PrismaClient, provider: ProviderGateway) {
  const app = await startFlow(provider);
  const shop = (code: string) => db.shop.findUniqueOrThrow({ where: { code } });
  return {
    ...app,
    /** The platform now holds this version of the order and its refunds, last changed at `at` (now by default). */
    async platformHas(shopCode: string, order: ChannelOrder, at = app.clock.now(), refunds: ChannelRefund[] = []) {
      app.marketplace(shopCode === 'LZ1' ? 'LAZADA' : 'SHOPEE').put(await shop(shopCode), order, at, refunds);
    },
    /** The platform pushes "this order changed", and we act on it. */
    async pushed(shopCode: string, externalOrderId: string) {
      await app.push(await shop(shopCode), externalOrderId);
      await app.marketplaceEvents();
    },
  };
}
