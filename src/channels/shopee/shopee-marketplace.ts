import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import type { ChannelSettlement } from '../../finance/channel-settlement.js';
import type { Listing, Shop } from '../../generated/prisma/client.js';
import type { ChannelOrder } from '../../orders/channel-order.js';
import type { ChannelRefund } from '../../refunds/channel-refund.js';
import { Clock } from '../../shared/clock.js';
import { Database } from '../../shared/database.js';
import { parseMoney } from '../../shared/money.js';
import type { DeliverableCard, MarketplaceAdapter, VariationPrice } from '../marketplace.js';
import { ShopeeApi, ShopeeRefused, ShopeeUnreachable, TOKEN_REFUSED } from './shopee-api.js';
import { ShopNeedsAuthorization } from '../shop-tokens.js';
import { ShopeeTokens } from './shopee-tokens.js';

const DAY_S = 24 * 60 * 60;
/** Shopee lists orders and returns at most 15 days at a time. */
const MAX_WINDOW_S = 15 * DAY_S;
const PAGE_SIZE = 100;
/** More pages than any shop of ours has in 15 days: Shopee repeating itself. */
const MAX_PAGES = 100;
/** An eSIM has no stock of its own: the provider sells as many as we ask for. */
const IN_STOCK = 999;

const money = z.number().transform((value, context) => {
  try {
    return parseMoney(String(value));
  } catch (error) {
    context.addIssue((error as Error).message);
    return z.NEVER;
  }
});

const orderPage = z.object({
  more: z.boolean().default(false),
  next_cursor: z.string().nullish(),
  order_list: z.array(z.object({ order_sn: z.string().min(1) })).default([]),
});
const returnPage = z.object({
  more: z.boolean().default(false),
  return: z
    .array(
      z.object({
        return_sn: z.string().min(1),
        order_sn: z.string().min(1),
        status: z.string(),
        reason: z.string().nullish(),
        refund_amount: money.nullish(),
        create_time: z.number(),
        item: z.array(z.object({ item_id: z.number(), model_id: z.number(), amount: z.number().int().positive() })).default([]),
      }),
    )
    .default([]),
});
const order = z.object({
  order_sn: z.string().min(1),
  order_status: z.string(),
  create_time: z.number(),
  pay_time: z.number().nullish(),
  total_amount: money.nullish(),
  buyer_user_id: z.number().nullish(),
  recipient_address: z
    .object({ name: z.string().nullish(), phone: z.string().nullish(), state: z.string().nullish() })
    .nullish(),
  item_list: z
    .array(
      z.object({
        item_id: z.number(),
        item_sku: z.string().nullish(),
        model_id: z.number(),
        model_sku: z.string().nullish(),
        model_quantity_purchased: z.number().int().positive(),
        model_original_price: money,
        model_discounted_price: money,
      }),
    )
    .default([]),
});
const orderDetail = z.object({ order_list: z.array(order).default([]) });
const escrow = z.object({ order_income: z.object({ escrow_amount: money }) });
const items = z.object({ item_id_list: z.array(z.number()).nullish() });
const models = z.object({ model: z.array(z.object({ model_id: z.number(), model_sku: z.string().nullish() })).default([]) });
const pushed = z.object({ failure_list: z.array(z.object({ model_id: z.number(), failed_reason: z.string() })).nullish() });

type ShopeeOrder = z.infer<typeof order>;

/** What the order needs from Shopee, besides what it returns by default. */
const ORDER_FIELDS = 'buyer_user_id,item_list,total_amount,pay_time,recipient_address';

/**
 * A Shopee shop, through Shopee Open Platform v2. Its field names stay in this folder. Sending an
 * eSIM through the chat, and marking an order shipped, are left as stubs, as agreed.
 */
@Injectable()
export class ShopeeMarketplace implements MarketplaceAdapter {
  private readonly logger = new Logger(ShopeeMarketplace.name);

  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly api: ShopeeApi,
    private readonly tokens: ShopeeTokens,
  ) {}

  isConnected(shop: Shop): Promise<boolean> {
    return this.tokens.isConnected(shop);
  }

  /** Orders, and orders whose returns, changed in that time. */
  async listUpdatedOrders(shop: Shop, from: Date, to: Date): Promise<string[]> {
    const changed = new Set<string>();
    for (const [start, end] of windows(seconds(from), seconds(to))) {
      let cursor = '';
      const seen = new Set<string>();
      do {
        const page = orderPage.parse(
          await this.call(shop, 'GET', '/api/v2/order/get_order_list', {
            time_range_field: 'update_time',
            time_from: start,
            time_to: end,
            page_size: PAGE_SIZE,
            cursor,
          }),
        );
        for (const { order_sn } of page.order_list) changed.add(order_sn);
        if (!page.more) break;
        // Stopping here would skip orders for good: the poll would move on past them.
        if (!page.next_cursor || seen.has(page.next_cursor)) throw new ShopeeUnreachable('Shopee gave no next page of orders');
        seen.add(page.next_cursor);
        cursor = page.next_cursor;
      } while (cursor);
      await this.eachReturn(shop, { update_time_from: start, update_time_to: end }, ({ order_sn }) => changed.add(order_sn));
    }
    return [...changed];
  }

  async fetchOrder(shop: Shop, externalOrderId: string): Promise<ChannelOrder | null> {
    const found = await this.detail(shop, externalOrderId);
    return found ? channelOrder(found) : null;
  }

  /**
   * Every return of the order. Shopee lists returns only by time, not by order, so this reads those
   * created from the order's time on, 15 days at a time.
   */
  async fetchRefunds(shop: Shop, externalOrderId: string): Promise<ChannelRefund[]> {
    const found = await this.detail(shop, externalOrderId);
    if (!found) return [];
    const lines = lineIds(found);
    const refunds: ChannelRefund[] = [];
    for (const [start, end] of windows(found.create_time, seconds(this.clock.now()))) {
      await this.eachReturn(shop, { create_time_from: start, create_time_to: end }, (ret) => {
        if (ret.order_sn !== externalOrderId) return;
        refunds.push({
          externalRefundId: ret.return_sn,
          status: refundStatus(ret.status),
          reason: ret.reason ?? null,
          totalMyr: ret.refund_amount ?? null,
          requestedAt: new Date(ret.create_time * 1000),
          items: ret.item.map((line) => ({
            externalItemId: lines.find((l) => l.itemId === line.item_id && l.modelId === line.model_id)?.key ?? key(line.item_id, line.model_id),
            quantity: line.amount,
          })),
        });
      });
    }
    return refunds;
  }

  /** What Shopee will pay us for the order. Final once the order is completed: its escrow is then released. */
  async fetchSettlement(shop: Shop, externalOrderId: string): Promise<ChannelSettlement | null> {
    const found = await this.detail(shop, externalOrderId);
    if (!found?.pay_time) return null;
    const { order_income } = escrow.parse(await this.call(shop, 'GET', '/api/v2/payment/get_escrow_detail', { order_sn: externalOrderId }));
    return {
      entries: [{ id: 'escrow', label: 'Escrow', amountMyr: order_income.escrow_amount, at: this.clock.now() }],
      complete: found.order_status === 'COMPLETED' || found.order_status === 'CANCELLED',
    };
  }

  /** Not written: Shopee's chat needs approval of its own. Logs ids only, never the eSIM. */
  async sendEsim(shop: Shop, externalOrderId: string, card: DeliverableCard): Promise<void> {
    this.logger.log(`Would send ${card.label} of order ${externalOrderId} in the chat of shop ${shop.code}`);
  }

  /** Not written: how an eSIM order is shipped on Shopee is to be agreed with Shopee. */
  async markShipped(shop: Shop, externalOrderId: string): Promise<void> {
    this.logger.log(`Would mark order ${externalOrderId} of shop ${shop.code} shipped`);
  }

  async pushPrices(shop: Shop, listing: Listing, prices: VariationPrice[]): Promise<void> {
    const linked = await this.link(shop, listing);
    await this.change(shop, listing, '/api/v2/product/update_price', {
      item_id: linked.itemId,
      price_list: prices.map((price) => ({ model_id: linked.modelOf(price.sku), original_price: Number(price.priceMyr.toFixed(2)) })),
    });
  }

  async pushStock(shop: Shop, listing: Listing, variation: { sku: string }, inStock: boolean): Promise<void> {
    const linked = await this.link(shop, listing);
    await this.change(shop, listing, '/api/v2/product/update_stock', {
      item_id: linked.itemId,
      stock_list: [{ model_id: linked.modelOf(variation.sku), seller_stock: [{ stock: inStock ? IN_STOCK : 0 }] }],
    });
  }

  /**
   * Changes a listing. One Shopee refuses may have been deleted and created again in Seller
   * Centre, under new ids: they are found again by SKU before the next try.
   */
  private async change(shop: Shop, listing: Listing, path: string, body: Record<string, unknown>): Promise<void> {
    try {
      refusedIn(pushed.parse(await this.call(shop, 'POST', path, body)));
    } catch (error) {
      if (error instanceof ShopeeRefused && /not_found|not found/i.test(`${error.code} ${error.message}`)) {
        await this.database.$transaction([
          this.database.listing.update({ where: { id: listing.id }, data: { externalItemId: null } }),
          this.database.listingVariation.updateMany({ where: { listingId: listing.id }, data: { externalSkuId: null } }),
        ]);
      }
      throw error;
    }
  }

  /**
   * Shopee's ids of a listing and its options. The seller creates the listing in Seller Centre with
   * our listing code as its parent SKU, and our SKUs as its options' SKUs; we find them by those.
   */
  private async link(shop: Shop, { id }: Listing): Promise<{ itemId: number; modelOf: (sku: string) => number }> {
    let listing = await this.database.listing.findUniqueOrThrow({ where: { id }, include: { variations: true } });
    if (!listing.externalItemId || listing.variations.some((v) => !v.externalSkuId)) {
      const { item_id_list } = items.parse(
        await this.call(shop, 'GET', '/api/v2/product/search_item', { item_sku: listing.code, page_size: 10, offset: '0' }),
      );
      const [itemId] = item_id_list ?? [];
      if (itemId === undefined) throw new Error(`Shopee has no listing whose parent SKU is ${listing.code}: create it in Seller Centre`);
      const { model } = models.parse(await this.call(shop, 'GET', '/api/v2/product/get_model_list', { item_id: itemId }));
      await this.database.$transaction([
        this.database.listing.update({ where: { id }, data: { externalItemId: String(itemId) } }),
        ...listing.variations.flatMap((variation) => {
          const found = model.find((m) => m.model_sku === variation.sku);
          return found ? [this.database.listingVariation.update({ where: { id: variation.id }, data: { externalSkuId: String(found.model_id) } })] : [];
        }),
      ]);
      listing = await this.database.listing.findUniqueOrThrow({ where: { id }, include: { variations: true } });
    }
    const ids = new Map(listing.variations.map((v) => [v.sku, v.externalSkuId]));
    return {
      itemId: Number(listing.externalItemId),
      modelOf: (sku) => {
        const modelId = ids.get(sku);
        if (!modelId) throw new Error(`Shopee listing ${listing.code} has no option with the SKU ${sku}: add it in Seller Centre`);
        return Number(modelId);
      },
    };
  }

  private async detail(shop: Shop, externalOrderId: string): Promise<ShopeeOrder | null> {
    const { order_list } = orderDetail.parse(
      await this.call(shop, 'GET', '/api/v2/order/get_order_detail', {
        order_sn_list: externalOrderId,
        response_optional_fields: ORDER_FIELDS,
      }),
    );
    return order_list.find((o) => o.order_sn === externalOrderId) ?? null;
  }

  private async eachReturn(
    shop: Shop,
    times: Record<string, number>,
    each: (ret: z.infer<typeof returnPage>['return'][number]) => void,
  ): Promise<void> {
    for (let page_no = 1; page_no <= MAX_PAGES; page_no++) {
      const page = returnPage.parse(
        await this.call(shop, 'GET', '/api/v2/returns/get_return_list', { page_no, page_size: PAGE_SIZE, ...times }),
      );
      page.return.forEach(each);
      if (!page.more) return;
    }
    throw new ShopeeUnreachable(`Shopee listed more than ${MAX_PAGES} pages of returns`);
  }

  /** A call for the shop; a token Shopee refuses is refreshed, and the call made once more. */
  private async call(shop: Shop, method: 'GET' | 'POST', path: string, params: Parameters<ShopeeApi['shopCall']>[3]): Promise<unknown> {
    if (!shop.externalShopId) throw new ShopNeedsAuthorization(shop);
    const shopId = Number(shop.externalShopId);
    const accessToken = await this.tokens.accessToken(shop);
    try {
      return await this.api.shopCall(method, path, { shopId, accessToken }, params);
    } catch (error) {
      if (!(error instanceof ShopeeRefused) || !TOKEN_REFUSED.includes(error.code)) throw error;
      const fresh = await this.tokens.refresh(shop, accessToken);
      return this.api.shopCall(method, path, { shopId, accessToken: fresh }, params);
    }
  }
}

/** An order line: one model of one item. The same model twice in an order is two lines. */
const key = (itemId: number, modelId: number) => `${itemId}:${modelId}`;

function lineIds(found: ShopeeOrder): { key: string; itemId: number; modelId: number }[] {
  const seen = new Map<string, number>();
  return found.item_list.map(({ item_id, model_id }) => {
    const base = key(item_id, model_id);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { key: count === 1 ? base : `${base}#${count}`, itemId: item_id, modelId: model_id };
  });
}

function channelOrder(found: ShopeeOrder): ChannelOrder {
  const paid = found.pay_time ? new Date(found.pay_time * 1000) : null;
  const lines = lineIds(found);
  const address = found.recipient_address;
  return {
    externalOrderId: found.order_sn,
    status: found.order_status === 'CANCELLED' ? 'CANCELLED' : paid ? 'PAID' : 'UNPAID',
    channelStatus: found.order_status,
    placedAt: new Date(found.create_time * 1000),
    paidAt: paid,
    buyerPaidMyr: paid ? (found.total_amount ?? null) : null,
    items: found.item_list.map((line, index) => ({
      externalItemId: lines[index]!.key,
      // Our SKU is the option's SKU; without one, the admin picks the product.
      sku: line.model_sku || line.item_sku || `SHOPEE-${key(line.item_id, line.model_id)}`,
      quantity: line.model_quantity_purchased,
      // A bundle deal shows 0 as its discounted price.
      unitPriceMyr: line.model_discounted_price.gt(0) ? line.model_discounted_price : line.model_original_price,
    })),
    buyer: found.buyer_user_id
      ? {
          id: String(found.buyer_user_id),
          name: address?.name ?? null,
          phone: address?.phone ?? null,
          email: null,
          region: address?.state ?? null,
        }
      : null,
  };
}

/**
 * A return as we follow it. Shopee decides: ACCEPTED refunds the buyer; CANCELLED (by the buyer)
 * and CLOSED (without a refund) end it. Anything else is still being decided.
 */
function refundStatus(status: string): ChannelRefund['status'] {
  if (status === 'ACCEPTED') return 'APPROVED';
  if (status === 'CANCELLED' || status === 'CLOSED') return 'REJECTED';
  return 'REQUESTED';
}

function refusedIn({ failure_list }: z.infer<typeof pushed>): void {
  if (failure_list && failure_list.length > 0) {
    throw new ShopeeRefused('model_refused', failure_list.map((f) => `${f.model_id}: ${f.failed_reason}`).join('; '));
  }
}

const seconds = (date: Date) => Math.floor(date.getTime() / 1000);

/** [from, to] in parts of at most 15 days. */
function windows(from: number, to: number): [number, number][] {
  const parts: [number, number][] = [];
  for (let start = from; start < to; start += MAX_WINDOW_S) parts.push([start, Math.min(start + MAX_WINDOW_S, to)]);
  return parts.length > 0 ? parts : [[from, to]];
}
