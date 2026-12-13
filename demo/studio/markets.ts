import { ConflictException, type INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { startFakeLazada, type FakeLazada } from '../../fake-server/fake-lazada.js';
import { startFakeShopee, type FakeShopee } from '../../fake-server/fake-shopee.js';
import { LazadaTokens } from '../../src/channels/lazada/lazada-tokens.js';
import { ShopeeTokens } from '../../src/channels/shopee/shopee-tokens.js';
import { MarketplaceOrders, MarketplaceEventsJob } from '../../src/channels/marketplace-orders.js';
import { PricePublishJob } from '../../src/pricing/price-publish-job.js';
import type { OrderItem, Shop } from '../../src/generated/prisma/client.js';
import type { Config } from '../../src/shared/config.js';
import { Database } from '../../src/shared/database.js';
import { Decimal } from '../../src/shared/money.js';

export interface PaidOrder {
  orderId: string;
  placedAt: string;
  paidAt: string;
  totalPaidMyr: string;
  items: { itemId: string; sku: string; quantity: number; unitPriceMyr: string }[];
}
const shopIds = { SP1: 100001, SP2: 100002, LZ1: '200001' };
export type Market = keyof typeof shopIds;

/** Local seller accounts. Only the showcase connects these in-process marketplace servers. */
export class Markets {
  private shopee!: FakeShopee;
  private lazada!: FakeLazada;
  private shops = new Map<Market, Shop>();
  private app!: INestApplication;

  async start(config: Config) {
    this.shopee = await startFakeShopee({ ...config.shopee, callbackUrl: '' });
    this.lazada = await startFakeLazada({ ...config.lazada, callbackUrl: '' });
    return {
      shopee: { ...config.shopee, baseUrl: this.shopee.url, authUrl: this.shopee.url + '/auth' },
      lazada: { ...config.lazada, baseUrl: this.lazada.url + '/rest', authUrl: this.lazada.url },
    };
  }
  async connect(app: INestApplication, publicUrl: string) {
    this.app = app;
    this.shopee.options.callbackUrl = publicUrl + '/webhooks/shopee';
    this.lazada.options.callbackUrl = publicUrl + '/webhooks/lazada';
    const db = app.get(Database);
    for (const code of Object.keys(shopIds) as Market[]) {
      const shop = await db.shop.findUniqueOrThrow({ where: { code } });
      const listings = await db.listing.findMany({
        where: { shopId: shop.id },
        orderBy: { code: 'asc' },
        include: { variations: { orderBy: { sku: 'asc' } } },
      });
      const id = shopIds[code];
      if (typeof id === 'string') {
        this.lazada.addSeller(id, shop.name);
        for (const l of listings)
          this.lazada.addProduct(
            id,
            l.variations.map((v) => v.sku),
          );
        await app.get(LazadaTokens).authorize(shop, this.lazada.authorize(id));
      } else {
        this.shopee.addShop(id, shop.name);
        for (const l of listings)
          this.shopee.addListing(
            id,
            l.code,
            l.variations.map((v) => v.sku),
          );
        await app.get(ShopeeTokens).authorize(shop, this.shopee.authorize(id), id);
      }
      this.shops.set(code, await db.shop.findUniqueOrThrow({ where: { code } }));
    }
    await app.get(PricePublishJob).runOnce();
  }

  async place(code: Market, body: PaidOrder) {
    const id = shopIds[code],
      sn = body.orderId,
      time = Date.parse(body.paidAt);
    const lines = body.items.map(({ sku, quantity, unitPriceMyr }) => ({ sku, quantity, price: Number(unitPriceMyr) }));
    let status: number;
    // A repeated push must keep the platform's original item ids.
    if (typeof id === 'string') {
      if (!this.lazada.sellers.get(id)!.orders.has(sn)) this.lazada.placeOrder(id, { order_id: sn, time, lines });
      status = await this.lazada.push(id, sn);
    } else {
      if (!this.shopee.shops.get(id)!.orders.has(sn))
        this.shopee.placeOrder(id, { order_sn: sn, time: Math.floor(time / 1000), lines, total: Number(body.totalPaidMyr) });
      status = await this.shopee.push(id, sn);
    }
    if (status < 200 || status >= 300) throw new ConflictException('Marketplace push failed.');
    await this.app.get(MarketplaceEventsJob).runOnce();
    const shop = this.shops.get(code)!;
    if (!(await this.app.get(Database).order.findFirst({ where: { shopId: shop.id, externalOrderId: sn } })))
      throw new ConflictException('Order not received yet. Retry with the same checkout.');
  }

  /** Simulate a seller-center update, then read it through the channel's normal polling path.
   * Multiple updates within one second can produce identical push bodies. */
  async refund(
    code: Market,
    sn: string,
    item: OrderItem,
    decision: 'request' | 'approve' | 'reject',
    existing?: string,
    amount?: string,
  ) {
    const id = shopIds[code],
      key = existing ?? randomUUID(),
      price = item.unitPriceMyr;
    const value = amount ? new Decimal(amount) : price;
    if (value.gt(price) || value.lte(0)) throw new ConflictException('Choose a positive amount no higher than the unit price.');
    if (typeof id === 'string') {
      const seller = this.lazada.sellers.get(id)!;
      const line = seller.reverses.get(key)?.lines[0]?.trade_order_line_id ?? item.externalItemId;
      this.lazada.putReverse(id, {
        reverse_order_id: key,
        trade_order_id: sn,
        request_type: 'ONLY_REFUND',
        time: Date.now(),
        lines: [
          {
            reverse_order_line_id: key,
            trade_order_line_id: line,
            reverse_status: { request: 'REFUND_INIT', approve: 'REFUND_SUCCESS', reject: 'REFUND_REJECTED' }[decision],
            refund_amount: value.times(100).toNumber(),
          },
        ],
      });
    } else {
      const order = this.shopee.shops.get(id)!.orders.get(sn)!;
      const line = order.item_list.find((l) => l.model_sku === item.sellerSku)!;
      const now = Math.floor(Date.now() / 1000);
      this.shopee.putReturn(id, {
        return_sn: key,
        order_sn: sn,
        status: { request: 'REQUESTED', approve: 'ACCEPTED', reject: 'CANCELLED' }[decision],
        refund_amount: value.toNumber(),
        create_time: now,
        time: now,
        item: [{ item_id: line.item_id, model_id: line.model_id, amount: 1, item_price: price.toNumber() }],
      });
    }
    await this.app.get(MarketplaceOrders).sync(this.shops.get(code)!, sn);
    return key;
  }
  /** Publish the simulated payout through the same platform APIs as a scheduled settlement. */
  async settle(code: Market, sn: string, kept: Decimal, fee: Decimal) {
    const id = shopIds[code];
    const now = Date.now();
    if (typeof id === 'number') {
      this.shopee.updateOrder(id, sn, Math.floor(now / 1000), { order_status: 'COMPLETED' });
      this.shopee.setEscrow(id, sn, kept.minus(fee).toNumber());
    } else {
      this.lazada.updateItems(id, sn, now, 'delivered');
      for (const [label, value] of [
        ['Item Price Credit', kept],
        ['Commission', fee.neg()],
      ] as const) {
        this.lazada.putTransaction(id, sn, {
          transaction_number: sn + '-' + label,
          amount: value.toFixed(2),
          fee_name: label,
          transaction_type: label,
          paid_status: 'Paid',
          transaction_date: new Date(now + 8 * 3600000).toISOString().slice(0, 10),
        });
      }
    }
    await this.app.get(MarketplaceOrders).sync(this.shops.get(code)!, sn);
  }

  async close() {
    await Promise.all([this.shopee.close(), this.lazada.close()]);
  }
}
