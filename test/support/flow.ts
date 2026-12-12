import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { onTestFinished } from 'vitest';
import { InMemoryMarketplaces } from './in-memory-marketplace.js';
import { Marketplaces } from '../../src/channels/marketplace.js';
import { MarketplaceEventsJob, MarketplaceOrders, MarketplacePollJob } from '../../src/channels/marketplace-orders.js';
import { DeliveryJob } from '../../src/fulfilment/delivery-job.js';
import { ProviderEventsJob } from '../../src/fulfilment/provider-events-job.js';
import { PurchaseAdmin } from '../../src/fulfilment/purchase-admin.js';
import { PurchaseJob } from '../../src/fulfilment/purchase-job.js';
import { Profits } from '../../src/finance/profits.js';
import { Reports } from '../../src/finance/reports.js';
import { SettlementJob } from '../../src/finance/settlement-job.js';
import type { Channel, PrismaClient, Shop } from '../../src/generated/prisma/client.js';
import { BuyerDetailsPurgeJob } from '../../src/orders/buyer-details-purge-job.js';
import { ChannelRefunds } from '../../src/refunds/channel-refunds.js';
import { ProviderRefunds } from '../../src/refunds/provider-refunds.js';
import { Refunds } from '../../src/refunds/refunds.js';
import { StoppedCardsJob } from '../../src/refunds/stopped-cards-job.js';
import { startApp, testWebsiteKey } from './app.js';
import type { ProviderGateway } from '../../src/provider/provider-gateway.js';

export const MINUTE = 60_000;

/** Three cards: two of one SKU, one of another. Seed with seedChina. */
export const order = {
  orderId: 'W1001',
  placedAt: '2026-01-15T03:58:00Z',
  paidAt: '2026-01-15T03:59:00Z',
  totalPaidMyr: '102.84',
  items: [
    { itemId: '1', sku: 'WEB-CN-DAY-1GB-03D', quantity: 2, unitPriceMyr: '14.88' },
    { itemId: '2', sku: 'WEB-CN-DAY-UNL-04D', quantity: 1, unitPriceMyr: '73.08' },
  ],
};
export const oneCard = { ...order, orderId: 'W1002', totalPaidMyr: '14.88', items: [{ ...order.items[0]!, quantity: 1 }] };
export const twoCards = { ...order, orderId: 'W1003', totalPaidMyr: '29.76', items: [{ ...order.items[0]!, quantity: 2 }] };

/** The applications of the running test, for the invariants to look at. */
export const runningApps = new Set<INestApplication<App>>();

/** The application, with a hand on each of its doors and jobs. */
export async function startFlow(provider: ProviderGateway, options: Omit<NonNullable<Parameters<typeof startApp>[0]>, 'databaseUrl' | 'provider'> = {}) {
  const started = await startApp({ ...options, provider });
  runningApps.add(started.app);
  onTestFinished(async () => {
    runningApps.delete(started.app);
    await started.app.close();
  });
  const api = () => request(started.app.getHttpServer());
  return {
    ...started,
    placeOrder: (body: object, key = testWebsiteKey) => api().post('/website/orders').set('x-api-key', key).send(body),
    sendWebhook: (raw: string) => api().post('/webhooks/provider').set('content-type', 'application/json').send(raw),
    /** The order, as the buyer's page asks for it. */
    orderPage: (path: string) => api().get(path).set('accept', 'application/json'),
    purchases: () => started.app.get(PurchaseJob).runOnce(),
    events: () => started.app.get(ProviderEventsJob).runOnce(),
    deliveries: () => started.app.get(DeliveryJob).runOnce(),
    admin: started.app.get(PurchaseAdmin),
    marketplace: (channel: Channel) => (started.app.get(Marketplaces) as InMemoryMarketplaces).adapterFor(channel),
    push: (shop: Shop, externalOrderId: string) =>
      started.app.get(MarketplaceOrders).recordPush(shop, externalOrderId, `{"order":"${externalOrderId}","at":${Math.random()}}`),
    marketplaceEvents: () => started.app.get(MarketplaceEventsJob).runOnce(),
    polls: () => started.app.get(MarketplacePollJob).runOnce(),
    askRefund: (orderPage: string, body: object) => api().post(`${orderPage}/refunds`).send(body),
    withdrawRefund: (orderPage: string, refundId: string) => api().delete(`${orderPage}/refunds/${refundId}`),
    refunds: started.app.get(Refunds),
    /** Approves a website refund as an admin does: having looked at whether each card was used. */
    approveRefund: async (refundId: string, amounts: Record<string, string> = {}) => {
      const refunds = started.app.get(Refunds);
      const seen = Object.fromEntries((await refunds.review(refundId)).map((card) => [card.cardId, card.usage]));
      return refunds.approve(refundId, { seen, amounts });
    },
    channelRefunds: started.app.get(ChannelRefunds),
    providerRefunds: started.app.get(ProviderRefunds),
    stoppedCards: () => started.app.get(StoppedCardsJob).runOnce(),
    settlements: () => started.app.get(SettlementJob).runOnce(),
    profits: started.app.get(Profits),
    reports: started.app.get(Reports),
    purgeBuyerDetails: () => started.app.get(BuyerDetailsPurgeJob).runOnce(),
    /** Sends the provider's webhook for this key and acts on it. */
    async notify(raw: string) {
      await this.sendWebhook(raw).expect(200);
      await this.events();
    },
  };
}

/** Cards with their attempts, in order: item, then position in the item. */
export const cardsOf = (db: PrismaClient) =>
  db.esimUnit.findMany({
    include: { attempts: { orderBy: { attemptNo: 'asc' } }, orderItem: true },
    orderBy: [{ orderItem: { externalItemId: 'asc' } }, { seq: 'asc' }],
  });
