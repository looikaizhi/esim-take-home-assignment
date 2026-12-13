import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import type { ChannelSettlement } from '../../finance/channel-settlement.js';
import type { Listing, Shop } from '../../generated/prisma/client.js';
import type { ChannelOrder } from '../../orders/channel-order.js';
import type { ChannelRefund } from '../../refunds/channel-refund.js';
import { Clock } from '../../shared/clock.js';
import { Database } from '../../shared/database.js';
import { Decimal, parseMoney } from '../../shared/money.js';
import type { DeliverableCard, MarketplaceAdapter, VariationPrice } from '../marketplace.js';
import { forgetPlatformIds } from '../platform-ids.js';
import { UnwrittenDelivery } from '../unwritten-delivery.js';
import { LazadaApi, LazadaRefused, LazadaUnreachable, type Params } from './lazada-api.js';
import { LazadaTokens } from './lazada-tokens.js';

const DAY = 24 * 60 * 60_000;
const ORDER_PAGE = 100;
/** GetReverseOrdersForSeller's own page size: its largest is not documented. */
const REVERSE_PAGE = 10;
const TRANSACTION_PAGE = 500;
/** More pages than any shop of ours has in one poll: Lazada repeating itself. */
const MAX_PAGES = 100;
/** How often a list that got shorter while it was read is read again. */
const READS = 3;
/** QueryTransactionDetails reads less than 180 days at a time. */
const MAX_FINANCE_DAYS = 179;
/** UpdatePriceQuantity changes at most 50 SKUs at a time. Lazada has no limit on a listing's price range. */
const MAX_SKUS = 50;
/** An eSIM has no stock of its own: the provider sells as many as we ask for. */
const IN_STOCK = 999;
/** Malaysia's time, for Lazada's dates. */
const MALAYSIA = 8 * 60 * 60_000;
/** An order item that will not change: its money can be final. */
const FINAL = ['delivered', 'canceled', 'returned', 'failed', 'lost'];
/** GetOrder's error for an order the shop does not have. */
const NO_SUCH_ORDER = '16';

const id = z.union([z.string(), z.number()]).transform(String).pipe(z.string().min(1));
const whole = z.union([z.number(), z.string().regex(/^-?\d+$/)]).transform(Number);
const money = z.union([z.string(), z.number()]).transform((value, context) => {
  try {
    return parseMoney(String(value).replaceAll(',', ''));
  } catch (error) {
    context.addIssue((error as Error).message);
    return z.NEVER;
  }
});
/** Lazada gives a refund in cents. */
const cents = z.union([z.number(), z.string().regex(/^\d+$/)]).transform((value) => parseMoney(String(value)).div(100));
const time = z.string().transform((text, context) => {
  const at = lazadaTime(text);
  if (!at) context.addIssue(`"${text}" is not a time`);
  return at ?? z.NEVER;
});
const address = z.object({ phone: z.string().nullish(), address3: z.string().nullish() });

const orderList = z.object({ data: z.object({ countTotal: whole.optional(), orders: z.array(z.object({ order_id: id })).default([]) }) });
const orderAnswer = z.object({
  data: z.object({
    order_id: id,
    created_at: time,
    statuses: z.array(z.string()).default([]),
    customer_first_name: z.string().nullish(),
    customer_last_name: z.string().nullish(),
    address_billing: address.nullish(),
    address_shipping: address.nullish(),
  }),
});
const itemsAnswer = z.object({
  data: z
    .array(
      z.object({
        order_item_id: id,
        sku: z.string().nullish(),
        sku_id: id.nullish(),
        status: z.string(),
        item_price: money,
        paid_price: money,
        buyer_id: id.nullish(),
        payment_time: whole.nullish(),
        created_at: time,
        updated_at: time.nullish(),
        reason: z.string().nullish(),
      }),
    )
    .default([]),
});
const reversePage = z.object({
  result: z.object({
    total: whole.default(0),
    items: z
      .array(
        z.object({
          reverse_order_id: id,
          trade_order_id: id,
          request_type: z.string().nullish(),
          reverse_order_lines: z
            .array(
              z.object({
                reverse_order_line_id: id,
                trade_order_line_id: id,
                reverse_status: z.string().nullish(),
                refund_amount: cents.nullish(),
                reason_text: z.string().nullish(),
                reason_code: id.nullish(),
                return_order_line_gmt_create: whole.nullish(),
              }),
            )
            .default([]),
        }),
      )
      .default([]),
  }),
});
const transactions = z.object({
  data: z
    .array(
      z.object({
        transaction_number: z.string().min(1),
        order_no: id.nullish(),
        amount: money,
        fee_name: z.string().nullish(),
        transaction_type: z.string().nullish(),
        transaction_date: z.string().nullish(),
        paid_status: z.string().nullish(),
      }),
    )
    .default([]),
});
const products = z.object({
  data: z
    .object({
      products: z.array(z.object({ item_id: id, skus: z.array(z.object({ SkuId: id, SellerSku: z.string() })).default([]) })).default([]),
    })
    .default({ products: [] }),
});

type LazadaOrder = z.infer<typeof orderAnswer>['data'];
type LazadaItem = z.infer<typeof itemsAnswer>['data'][number];
type ReverseOrder = z.infer<typeof reversePage>['result']['items'][number];
/** A reverse order line, with the request type of its reverse order. */
type Line = ReverseOrder['reverse_order_lines'][number] & { request_type: ReverseOrder['request_type'] };

/**
 * A Lazada shop, through Lazada Open Platform. Its field names stay in this folder. Lazada lists
 * one order item for each unit bought, so every line here is one card. Sending an eSIM through
 * the chat, and marking an order shipped, are left as stubs, as agreed.
 */
@Injectable()
export class LazadaMarketplace implements MarketplaceAdapter {
  private readonly delivery = new UnwrittenDelivery(new Logger(LazadaMarketplace.name));

  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly api: LazadaApi,
    private readonly tokens: LazadaTokens,
  ) {}

  isConnected(shop: Shop): Promise<boolean> {
    return this.tokens.isConnected(shop);
  }

  /** Orders, and orders whose reverse orders, changed in that time. */
  async listUpdatedOrders(shop: Shop, from: Date, to: Date): Promise<string[]> {
    const orders = await everyPage('orders', async (page) => {
      const { data } = orderList.parse(
        await this.call(shop, 'GET', '/orders/get', {
          update_after: from.toISOString(),
          update_before: to.toISOString(),
          sort_by: 'updated_at',
          sort_direction: 'ASC',
          offset: page * ORDER_PAGE,
          limit: ORDER_PAGE,
        }),
      );
      return { items: data.orders, total: data.countTotal ?? null, last: data.orders.length < ORDER_PAGE };
    });
    const modified = { ReverseOrderLineModifiedTimeRangeStart: from.getTime(), ReverseOrderLineModifiedTimeRangeEnd: to.getTime() };
    const reverses = await this.reverseOrders(shop, modified);
    return [...new Set([...orders.map((order) => order.order_id), ...reverses.map((reverse) => reverse.trade_order_id)])];
  }

  async fetchOrder(shop: Shop, externalOrderId: string): Promise<ChannelOrder | null> {
    const order = await this.order(shop, externalOrderId);
    return order ? channelOrder(order, await this.items(shop, externalOrderId)) : null;
  }

  /**
   * Every refund of the order. A reverse order line is a request, and Lazada decides each on its
   * own; an order item, which is one card, is refunded at most once. Once Lazada has refunded an
   * item, by a line it approved or by cancelling or taking back the item, which says no line, it is
   * one refund of that item, whatever order its lines are read in. That refund carries on the
   * request it answers, the first not refused, with the card it holds; a line approving it is part
   * of it, and any later request still open has had its answer, and ends. A refused one stays.
   */
  async fetchRefunds(shop: Shop, externalOrderId: string): Promise<ChannelRefund[]> {
    if (!(await this.order(shop, externalOrderId))) return [];
    const items = await this.items(shop, externalOrderId);
    const created = (line: Line) => line.return_order_line_gmt_create ?? 0;
    const lines = (await this.reverseOrders(shop, { trade_order_id: externalOrderId }))
      .flatMap((reverse) => reverse.reverse_order_lines.map((line) => ({ ...line, request_type: reverse.request_type })))
      .sort((a, b) => created(a) - created(b) || a.reverse_order_line_id.localeCompare(b.reverse_order_line_id));
    const request = (line: Line, status: ChannelRefund['status']): ChannelRefund => ({
      externalRefundId: line.reverse_order_line_id,
      status,
      reason: line.reason_text ?? line.reason_code ?? line.request_type ?? null,
      totalMyr: line.refund_amount?.gt(0) ? line.refund_amount : null,
      requestedAt: line.return_order_line_gmt_create ? new Date(line.return_order_line_gmt_create) : this.clock.now(),
      items: [{ externalItemId: line.trade_order_line_id, quantity: 1 }],
    });

    const refunds: ChannelRefund[] = [];
    for (const item of items) {
      const ofItem = lines.filter((line) => line.trade_order_line_id === item.order_item_id);
      const refused = ofItem.filter((line) => lineStatus(line.reverse_status) === 'REJECTED');
      const notRefused = ofItem.filter((line) => !refused.includes(line));
      const approving = notRefused.filter((line) => lineStatus(line.reverse_status) === 'APPROVED');
      if (item.status !== 'canceled' && item.status !== 'returned' && approving.length === 0) {
        refunds.push(...ofItem.map((line) => request(line, lineStatus(line.reverse_status))));
        continue;
      }
      const id = refundOfItem(item.order_item_id);
      // The first request not refused is the one answered, whatever came after it: so it stays the same.
      const [answer, ...after] = notRefused;
      const said = answer
        ? { ...request(answer, 'APPROVED'), replaces: answer.reverse_order_line_id }
        : { status: 'APPROVED' as const, reason: item.reason || 'Cancelled', requestedAt: item.updated_at ?? item.created_at };
      // What a line approving it says, or the request it answers, or else what was paid for the item.
      const amount = [...approving, ...notRefused].find((line) => line.refund_amount?.gt(0))?.refund_amount ?? item.paid_price;
      refunds.push(
        ...refused.map((line) => request(line, 'REJECTED')),
        // Answered by the item's refund: each ends, letting go of a card it may hold.
        ...after.map((line) => ({ ...request(line, 'REJECTED'), reason: `Refunded once, as ${id}` })),
        { ...said, externalRefundId: id, totalMyr: amount, items: [{ externalItemId: item.order_item_id, quantity: 1 }] },
      );
    }
    return refunds;
  }

  /**
   * The order's finance transactions. Lazada has no "settled" mark of its own: an order is taken
   * as settled once every item is in a final status and every transaction of it has been paid out,
   * or every item was cancelled.
   */
  async fetchSettlement(shop: Shop, externalOrderId: string): Promise<ChannelSettlement | null> {
    const items = await this.items(shop, externalOrderId);
    if (items.length === 0 || items.every((item) => item.status === 'unpaid')) return null;
    const rows = new Map<string, z.infer<typeof transactions>['data'][number]>();
    const start = Math.min(...items.map((item) => item.created_at.getTime()));
    for (const [from, to] of financeWindows(start, this.clock.now().getTime())) {
      for (let page = 0; ; page++) {
        if (page === MAX_PAGES) throw new LazadaUnreachable(`Lazada listed more than ${MAX_PAGES} pages of transactions`);
        const { data } = transactions.parse(
          await this.call(shop, 'GET', '/finance/transaction/details/get', {
            trade_order_id: externalOrderId,
            start_time: from,
            end_time: to,
            offset: page * TRANSACTION_PAGE,
            limit: TRANSACTION_PAGE,
          }),
        );
        for (const row of data) if (!row.order_no || row.order_no === externalOrderId) rows.set(row.transaction_number, row);
        if (data.length < TRANSACTION_PAGE) break;
      }
    }
    const all = [...rows.values()];
    const paidOut = all.length > 0 && all.every((row) => /^(paid|yes)$/i.test(row.paid_status ?? ''));
    const cancelled = items.every((item) => item.status === 'canceled');
    return {
      entries: all.map((row) => ({
        id: row.transaction_number,
        label: row.fee_name || row.transaction_type || 'Transaction',
        amountMyr: row.amount,
        at: (row.transaction_date && lazadaTime(row.transaction_date)) || this.clock.now(),
      })),
      complete: items.every((item) => FINAL.includes(item.status)) && (cancelled || paidOut),
    };
  }

  async sendEsim(shop: Shop, externalOrderId: string, card: DeliverableCard): Promise<void> {
    this.delivery.sendEsim(shop, externalOrderId, card);
  }

  /** On Lazada, also where an eSIM order would be marked delivered (DeliverDigital). */
  async markShipped(shop: Shop, externalOrderId: string): Promise<void> {
    this.delivery.markShipped(shop, externalOrderId);
  }

  async pushPrices(shop: Shop, listing: Listing, prices: VariationPrice[]): Promise<void> {
    const linked = await this.link(shop, listing);
    for (let start = 0; start < prices.length; start += MAX_SKUS) {
      const skus = prices.slice(start, start + MAX_SKUS).map((price) => ({ ...linked.idsOf(price.sku), Price: price.priceMyr.toFixed(2) }));
      await this.change(shop, listing, skus);
    }
  }

  async pushStock(shop: Shop, listing: Listing, variation: { sku: string }, inStock: boolean): Promise<void> {
    const linked = await this.link(shop, listing);
    await this.change(shop, listing, [{ ...linked.idsOf(variation.sku), Quantity: String(inStock ? IN_STOCK : 0) }]);
  }

  /**
   * Changes a product's SKUs. One Lazada no longer has may have been deleted and created again in
   * Seller Center, under new ids. Lazada does not document the error it then gives, so after any
   * refusal the ids are found again by SKU before the next try: one more call, at worst.
   */
  private async change(shop: Shop, listing: Listing, skus: Record<string, string>[]): Promise<void> {
    const xml = skus.map((sku) => `<Sku>${Object.entries(sku).map(([name, value]) => `<${name}>${escapeXml(value)}</${name}>`).join('')}</Sku>`);
    try {
      await this.call(shop, 'POST', '/product/price_quantity/update', { payload: `<Request><Product><Skus>${xml.join('')}</Skus></Product></Request>` });
    } catch (error) {
      if (error instanceof LazadaRefused) {
        await forgetPlatformIds(this.database, listing);
      }
      throw error;
    }
  }

  /**
   * Lazada's ids of a listing and its options. The seller creates the listing in Seller Center as
   * one product, with our SKUs as its SKUs' seller SKUs; we find it by those.
   */
  private async link(shop: Shop, { id: listingId }: Listing): Promise<{ idsOf: (sku: string) => Record<string, string> }> {
    let listing = await this.database.listing.findUniqueOrThrow({ where: { id: listingId }, include: { variations: true } });
    if (!listing.externalItemId || listing.variations.some((v) => !v.externalSkuId)) {
      const skus = listing.variations.map((v) => v.sku);
      const { data } = products.parse(
        await this.call(shop, 'GET', '/products/get', { filter: 'all', sku_seller_list: JSON.stringify(skus), limit: 50 }),
      );
      const product = data.products.find((p) => p.skus.some((s) => skus.includes(s.SellerSku)));
      if (!product) throw new Error(`Lazada has no product with the SKUs of listing ${listing.code}: create it in Seller Center`);
      await this.database.$transaction([
        this.database.listing.update({ where: { id: listingId }, data: { externalItemId: product.item_id } }),
        ...listing.variations.flatMap((variation) => {
          const found = product.skus.find((s) => s.SellerSku === variation.sku);
          return found ? [this.database.listingVariation.update({ where: { id: variation.id }, data: { externalSkuId: found.SkuId } })] : [];
        }),
      ]);
      listing = await this.database.listing.findUniqueOrThrow({ where: { id: listingId }, include: { variations: true } });
    }
    const ids = new Map(listing.variations.map((v) => [v.sku, v.externalSkuId]));
    return {
      idsOf: (sku) => {
        const skuId = ids.get(sku);
        if (!skuId) throw new Error(`Lazada product of listing ${listing.code} has no SKU ${sku}: add it in Seller Center`);
        return { ItemId: listing.externalItemId!, SkuId: skuId, SellerSku: sku };
      },
    };
  }

  /** The order; null when the shop has no such order. */
  private async order(shop: Shop, externalOrderId: string): Promise<LazadaOrder | null> {
    try {
      return orderAnswer.parse(await this.call(shop, 'GET', '/order/get', { order_id: externalOrderId })).data;
    } catch (error) {
      if (error instanceof LazadaRefused && error.code === NO_SUCH_ORDER) return null;
      throw error;
    }
  }

  private async items(shop: Shop, externalOrderId: string): Promise<LazadaItem[]> {
    return itemsAnswer.parse(await this.call(shop, 'GET', '/order/items/get', { order_id: externalOrderId })).data;
  }

  /** Each reverse order once, as last read. */
  private async reverseOrders(shop: Shop, filter: Params): Promise<ReverseOrder[]> {
    const found = await everyPage('reverse orders', async (page) => {
      const page_no = page + 1;
      const { result } = reversePage.parse(await this.call(shop, 'GET', '/reverse/getreverseordersforseller', { ...filter, page_no, page_size: REVERSE_PAGE }));
      return { items: result.items, total: result.total, last: result.items.length === 0 || page_no * REVERSE_PAGE >= result.total };
    });
    return [...new Map(found.map((reverse) => [reverse.reverse_order_id, reverse])).values()];
  }

  private call(shop: Shop, method: 'GET' | 'POST', path: string, params: Params): Promise<unknown> {
    return this.tokens.call(shop, (accessToken) => this.api.call(method, path, accessToken, params));
  }
}

function channelOrder(order: LazadaOrder, items: LazadaItem[]): ChannelOrder {
  const paymentTimes = items.flatMap((item) => (item.payment_time ? [item.payment_time] : []));
  const cancelled = items.length > 0 && items.every((item) => item.status === 'canceled');
  const unpaid = items.some((item) => item.status === 'unpaid');
  // Without a payment time, as with cash on delivery, an order that is past unpaid was paid when placed.
  const paidAt = paymentTimes.length > 0 ? new Date(Math.min(...paymentTimes)) : !cancelled && !unpaid ? order.created_at : null;
  const name = [order.customer_first_name, order.customer_last_name].filter(Boolean).join(' ');
  const buyerId = items.find((item) => item.buyer_id)?.buyer_id;
  return {
    externalOrderId: order.order_id,
    status: cancelled ? 'CANCELLED' : unpaid ? 'UNPAID' : 'PAID',
    channelStatus: (order.statuses.length > 0 ? order.statuses : [...new Set(items.map((item) => item.status))]).join(','),
    placedAt: order.created_at,
    paidAt: unpaid ? null : paidAt,
    buyerPaidMyr: unpaid || !paidAt ? null : items.reduce((sum, item) => sum.plus(item.paid_price), new Decimal(0)),
    items: items.map((item) => ({
      externalItemId: item.order_item_id,
      // Our SKU is the seller SKU; without one, the admin picks the product.
      sku: item.sku || `LAZADA-${item.sku_id ?? item.order_item_id}`,
      quantity: 1,
      unitPriceMyr: item.item_price,
      paidMyr: item.paid_price,
      cancelled: item.status === 'canceled',
    })),
    buyer: buyerId
      ? {
          id: buyerId,
          name: name || null,
          phone: order.address_billing?.phone ?? order.address_shipping?.phone ?? null,
          email: null,
          region: order.address_shipping?.address3 ?? null,
        }
      : null,
  };
}

/** Statuses of a reverse order line, as Lazada's documents and pushes name them. */
const APPROVED = ['CANCEL_SUCCESS', 'CANCEL_REFUND_ISSUED', 'REFUND_PENDING', 'REFUND_SUCCESS', 'RTW_REFUND_PENDING'];
const REJECTED = ['REQUEST_REJECT', 'REQUEST_CANCEL', 'RTM_CANCELED', 'RTW_CANCELED', 'RTW_REJECT', 'REFUND_REJECTED'];

/** Our id for the one refund of an order item that Lazada refunded. */
const refundOfItem = (orderItemId: string) => `item-${orderItemId}`;

/** What a reverse order line says by itself, without its item's status. */
function lineStatus(reverseStatus: string | null | undefined): ChannelRefund['status'] {
  if (reverseStatus && APPROVED.includes(reverseStatus)) return 'APPROVED';
  if (reverseStatus && REJECTED.includes(reverseStatus)) return 'REJECTED';
  return 'REQUESTED';
}

/** Lazada's times come as 2018-02-09T22:44:30+08:00, or as 2014-10-15 18:36:05 +0800. */
export function lazadaTime(text: string): Date | null {
  const spaced = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ?([+-]\d{2}):?(\d{2})$/.exec(text);
  const at = new Date(spaced ? `${spaced[1]}T${spaced[2]}${spaced[3]}:${spaced[4]}` : text);
  return Number.isNaN(at.getTime()) ? null : at;
}

/** Malaysian dates from the order's day to today, each once, in parts QueryTransactionDetails takes. */
export function financeWindows(from: number, to: number): [string, string][] {
  // Each date as midnight UTC of that date, so that whole days are counted whatever the hour.
  const dateOf = (at: number) => Date.parse(new Date(at + MALAYSIA).toISOString().slice(0, 10));
  const text = (date: number) => new Date(date).toISOString().slice(0, 10);
  const last = dateOf(to);
  const parts: [string, string][] = [];
  for (let start = dateOf(from); start <= last; start += (MAX_FINANCE_DAYS + 1) * DAY) {
    parts.push([text(start), text(Math.min(start + MAX_FINANCE_DAYS * DAY, last))]);
  }
  return parts;
}

interface Page<T> {
  items: T[];
  /** How many the whole list holds, as Lazada says with this page. */
  total: number | null;
  last: boolean;
}

/**
 * Every page of a list Lazada pages by offset. One that gets shorter while it is read moves items
 * back past a page read already: so it is read again from the start, up to 3 times, and every
 * reading counts.
 */
async function everyPage<T>(what: string, read: (page: number) => Promise<Page<T>>): Promise<T[]> {
  const found: T[] = [];
  for (let reading = 1; ; reading++) {
    let first: number | null = null;
    let shorter = false;
    for (let page = 0; ; page++) {
      if (page === MAX_PAGES) throw new LazadaUnreachable(`Lazada listed more than ${MAX_PAGES} pages of ${what}`);
      const { items, total, last } = await read(page);
      found.push(...items);
      first ??= total;
      if (total !== null && first !== null && total < first) shorter = true;
      if (last) break;
    }
    if (!shorter || reading === READS) return found;
  }
}

function escapeXml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
}
