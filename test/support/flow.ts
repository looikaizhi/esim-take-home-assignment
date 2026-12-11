import request from 'supertest';
import { onTestFinished } from 'vitest';
import { DeliveryJob } from '../../src/fulfilment/delivery-job.js';
import { ProviderEventsJob } from '../../src/fulfilment/provider-events-job.js';
import { PurchaseAdmin } from '../../src/fulfilment/purchase-admin.js';
import { PurchaseJob } from '../../src/fulfilment/purchase-job.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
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

/** The application, with a hand on each of its doors and jobs. */
export async function startFlow(provider: ProviderGateway) {
  const started = await startApp({ provider });
  onTestFinished(() => started.app.close());
  const api = () => request(started.app.getHttpServer());
  return {
    ...started,
    placeOrder: (body: object, key = testWebsiteKey) => api().post('/website/orders').set('x-api-key', key).send(body),
    sendWebhook: (raw: string) => api().post('/webhooks/provider').set('content-type', 'application/json').send(raw),
    orderPage: (path: string) => api().get(path),
    purchases: () => started.app.get(PurchaseJob).runOnce(),
    events: () => started.app.get(ProviderEventsJob).runOnce(),
    deliveries: () => started.app.get(DeliveryJob).runOnce(),
    admin: started.app.get(PurchaseAdmin),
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
