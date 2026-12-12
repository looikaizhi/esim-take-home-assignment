import { createHmac, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { amount, ByHandMistake, byHandAnswer, field, linesOf, oneOf } from './by-hand.js';

/**
 * Lazada Open Platform, in one small process, for running without an App: the calls this system
 * makes, as Lazada's documents describe them. Its signature code is its own. It keeps Lazada's
 * rules that matter here: every unit bought is an order item of its own, an access token can be
 * refused, and finance transactions are read less than 180 days at a time.
 */

export interface FakeLazadaOptions {
  appKey: string;
  appSecret: string;
  /** Where pushes go: our /webhooks/lazada, as set in the App Console. Can be set after the start. */
  callbackUrl: string;
  port?: number;
  /** Lazada's own time, in ms: tests give theirs. */
  now?: () => number;
}

export interface LazadaItem {
  order_item_id: string;
  order_id: string;
  sku: string;
  sku_id: string;
  shop_sku: string;
  status: string;
  item_price: string;
  paid_price: string;
  buyer_id: string;
  payment_time: number | null;
  created_at: string;
  updated_at: string;
  reason: string;
  currency: string;
  is_digital: number;
}

export interface LazadaOrder {
  order_id: string;
  order_number: string;
  created_at: string;
  updated_at: string;
  price: string;
  items_count: number;
  statuses: string[];
  customer_first_name: string;
  customer_last_name: string;
  payment_method: string;
  address_billing: { phone: string; address3: string; country: string };
  address_shipping: { phone: string; address3: string; country: string };
}

export interface LazadaReverseLine {
  reverse_order_line_id: string;
  trade_order_line_id: string;
  reverse_status: string;
  refund_amount: number;
  reason_text?: string;
}

interface Reverse {
  reverse_order_id: string;
  trade_order_id: string;
  request_type: string;
  modified: number;
  created: number;
  lines: LazadaReverseLine[];
}

export interface LazadaTransaction {
  transaction_number: string;
  amount: string;
  fee_name: string;
  transaction_type: string;
  paid_status: 'Paid' | 'Not paid';
  /** YYYY-MM-DD */
  transaction_date: string;
}

interface Seller {
  name: string;
  products: Map<string, { skus: { SkuId: string; SellerSku: string; price: number | null; quantity: number | null }[] }>;
  orders: Map<string, { order: LazadaOrder; items: LazadaItem[]; updated: number }>;
  reverses: Map<string, Reverse>;
  transactions: Map<string, LazadaTransaction[]>;
}

export interface FakeLazada {
  readonly url: string;
  options: FakeLazadaOptions;
  readonly sellers: Map<string, Seller>;
  readonly stats: { tokenCreates: number; refreshes: number; calls: { path: string; sellerId: string }[] };
  addSeller(sellerId: string, name: string): void;
  /** As if the seller had authorized us: the code our redirect address gets. */
  authorize(sellerId: string): string;
  /** A product in Seller Center, with our SKUs as its seller SKUs. Returns its item id. */
  addProduct(sellerId: string, sellerSkus: string[]): string;
  /** A buyer orders: one order item for each unit, at the published prices unless given. Time in ms. */
  placeOrder(sellerId: string, order: { order_id: string; time: number; paid?: boolean; lines: { sku: string; quantity: number; price?: number }[] }): LazadaOrder;
  /** Order items change status, at this time: all of them, or those given. */
  updateItems(sellerId: string, orderId: string, time: number, status: string, itemIds?: string[]): void;
  /** A reverse order is opened or changes, at this time. */
  putReverse(sellerId: string, reverse: { reverse_order_id: string; trade_order_id: string; request_type: string; time: number; lines: LazadaReverseLine[] }): void;
  /** A finance transaction of the order is added, or changes. */
  putTransaction(sellerId: string, orderId: string, row: LazadaTransaction): void;
  /** Sends a push for this order, signed as Lazada signs it. Returns our status code. */
  push(sellerId: string, orderId: string, messageType?: number): Promise<number>;
  refuseAccessTokens(): void;
  /** Lazada refuses the refresh tokens it gave so far, as when an authorization ends. */
  refuseRefreshTokens(): void;
  slowRefresh(ms: number): void;
  /** The next refreshes answer with a backend error, as Lazada does when it is down. */
  failRefreshes(count: number): void;
  close(): Promise<void>;
}

const ACCESS_LASTS_S = 10 * 24 * 60 * 60;
const REFRESH_LASTS_S = 50 * 24 * 60 * 60;
const MALAYSIA = 8 * 60 * 60_000;

/** As GetOrderItems gives times: 2026-01-15T12:00:00+08:00. */
export const isoTime = (ms: number) => `${new Date(ms + MALAYSIA).toISOString().slice(0, 19)}+08:00`;
/** As GetOrder gives them: 2026-01-15 12:00:00 +0800. */
const spacedTime = (ms: number) => `${new Date(ms + MALAYSIA).toISOString().slice(0, 19).replace('T', ' ')} +0800`;

export async function startFakeLazada(options: FakeLazadaOptions): Promise<FakeLazada> {
  const sellers = new Map<string, Seller>();
  const stats: FakeLazada['stats'] = { tokenCreates: 0, refreshes: 0, calls: [] };
  const codes = new Map<string, string>();
  const accessTokens = new Map<string, { sellerId: string; refused: boolean }>();
  const refreshTokens = new Map<string, { sellerId: string; refused: boolean; ends: number }>();
  let refreshDelayMs = 0;
  let failingRefreshes = 0;
  let nextId = 5_000_000;
  const now = () => (options.now ?? Date.now)();

  const sellerOf = (sellerId: string) => {
    const seller = sellers.get(sellerId);
    if (!seller) throw new Error(`The fake Lazada has no seller ${sellerId}`);
    return seller;
  };
  const requestId = () => randomBytes(8).toString('hex');
  const ok = (fields: object) => ({ body: { code: '0', request_id: requestId(), ...fields } });
  const refuse = (code: string, message: string, type = 'ISV') => ({ status: 200, body: { type, code, message, request_id: requestId() } });
  const tokens = (sellerId: string, refreshToken: string, list: 'country_user_info' | 'country_user_info_list') => {
    const access = randomBytes(16).toString('hex');
    accessTokens.set(access, { sellerId, refused: false });
    const refresh = refreshTokens.get(refreshToken)!;
    return ok({
      access_token: access,
      refresh_token: refreshToken,
      expires_in: ACCESS_LASTS_S,
      refresh_expires_in: Math.max(Math.floor((refresh.ends - now()) / 1000), 0),
      account: `seller-${sellerId}@example.com`,
      account_platform: 'seller_center',
      country: 'my',
      [list]: [{ country: 'my', seller_id: sellerId, user_id: sellerId, short_code: `MY${sellerId}` }],
    });
  };
  /** Its own: the documented HMAC-SHA256 of the path and the sorted names and values, in upper-case hex. */
  const signOf = (path: string, params: Record<string, string>) =>
    createHmac('sha256', options.appSecret)
      .update(path + Object.keys(params).filter((name) => params[name]).sort().map((name) => `${name}${params[name]}`).join(''))
      .digest('hex')
      .toUpperCase();

  type Answer = { status?: number; body?: unknown; html?: string };
  async function handle(method: string, url: URL, form: URLSearchParams, json: Record<string, unknown>): Promise<Answer> {
    const path = url.pathname;
    if (path === '/oauth/authorize') {
      const q = url.searchParams;
      if (q.get('client_id') !== options.appKey) return { status: 400, html: 'Unknown client_id' };
      const redirect = q.get('redirect_uri') ?? '';
      const state = q.get('state');
      const links = [...sellers].map(([sellerId, seller]) => {
        const code = fake.authorize(sellerId);
        const back = `${redirect}${redirect.includes('?') ? '&' : '?'}code=${code}${state ? `&state=${encodeURIComponent(state)}` : ''}`;
        return `<li><a href="${back}">${seller.name} (${sellerId})</a></li>`;
      });
      return { html: `<!doctype html><title>Fake Lazada</title><h1>Authorize this App</h1><p>Log in as the seller:</p><ul>${links.join('')}</ul>` };
    }
    if (path.startsWith('/fake/') && method === 'POST') return byHandAnswer(json, (fields) => byHand(path, fields));
    if (!path.startsWith('/rest/')) return { status: 404, body: { code: 'InvalidApiPath', message: 'Not found' } };

    const api = path.slice('/rest'.length);
    const params: Record<string, string> = {};
    for (const [name, value] of [...url.searchParams, ...form]) if (name !== 'sign') params[name] = value;
    if (params.app_key !== options.appKey) return refuse('InvalidAppKey', 'Wrong app_key');
    if ((url.searchParams.get('sign') ?? form.get('sign')) !== signOf(api, params)) return refuse('IncompleteSignature', 'The request signature does not conform to lazop standards');

    if (api === '/auth/token/create') {
      const sellerId = codes.get(params.code ?? '');
      if (!sellerId) return refuse('InvalidCode', 'Invalid authorization code');
      codes.delete(params.code!);
      stats.tokenCreates++;
      const refresh = randomBytes(16).toString('hex');
      refreshTokens.set(refresh, { sellerId, refused: false, ends: now() + REFRESH_LASTS_S * 1000 });
      return tokens(sellerId, refresh, 'country_user_info');
    }
    if (api === '/auth/token/refresh') {
      stats.refreshes++;
      if (failingRefreshes > 0) {
        failingRefreshes--;
        return refuse('ServiceUnavailable', 'Backend service is unavailable', 'ISP');
      }
      if (refreshDelayMs) await new Promise((resolve) => setTimeout(resolve, refreshDelayMs));
      const token = refreshTokens.get(params.refresh_token ?? '');
      if (!token || token.refused || token.ends <= now()) return refuse('IllegalRefreshToken', 'The specified refresh token is invalid or expired');
      return tokens(token.sellerId, params.refresh_token!, 'country_user_info_list');
    }

    const access = accessTokens.get(params.access_token ?? '');
    if (!access || access.refused) return refuse('IllegalAccessToken', 'The specified access token is invalid or expired');
    const seller = sellerOf(access.sellerId);
    stats.calls.push({ path: api, sellerId: access.sellerId });
    const orderOf = (orderId: string) => seller.orders.get(orderId);

    switch (api) {
      case '/orders/get': {
        const after = Date.parse(params.update_after ?? '');
        const before = Date.parse(params.update_before ?? '');
        if (Number.isNaN(after)) return refuse('17', 'E017: Invalid Date Format');
        const limit = Number(params.limit ?? 10);
        if (!(limit >= 1 && limit <= 100)) return refuse('19', 'E019: Invalid Limit');
        const found = [...seller.orders.values()]
          .filter(({ updated }) => updated >= after && (Number.isNaN(before) || updated <= before))
          .sort((a, b) => a.updated - b.updated || a.order.order_id.localeCompare(b.order.order_id));
        const offset = Number(params.offset ?? 0);
        const page = found.slice(offset, offset + limit).map(({ order }) => order);
        return ok({ data: { count: String(page.length), countTotal: String(found.length), orders: page } });
      }
      case '/order/get': {
        const found = orderOf(params.order_id ?? '');
        return found ? ok({ data: found.order }) : refuse('16', 'E016: Invalid Order ID');
      }
      case '/order/items/get': {
        const found = orderOf(params.order_id ?? '');
        return found ? ok({ data: found.items }) : refuse('16', 'E016: Invalid Order ID');
      }
      case '/reverse/getreverseordersforseller': {
        const size = Number(params.page_size);
        const pageNo = Number(params.page_no);
        if (!(size >= 1) || !(pageNo >= 1)) return refuse('MissingParameter', 'page_size and page_no are mandatory');
        const from = Number(params.ReverseOrderLineModifiedTimeRangeStart ?? -Infinity);
        const to = Number(params.ReverseOrderLineModifiedTimeRangeEnd ?? Infinity);
        const found = [...seller.reverses.values()]
          .filter((r) => !params.trade_order_id || r.trade_order_id === params.trade_order_id)
          .filter((r) => r.modified >= from && r.modified <= to)
          .sort((a, b) => a.reverse_order_id.localeCompare(b.reverse_order_id));
        const items = found.slice((pageNo - 1) * size, pageNo * size).map((r) => ({
          reverse_order_id: r.reverse_order_id,
          trade_order_id: r.trade_order_id,
          request_type: r.request_type,
          is_rtm: r.request_type === 'RETURN',
          reverse_order_lines: r.lines.map((line) => ({
            reason_text: 'Change of mind',
            reason_code: '123',
            ...line,
            ofc_status: 'INITIAL',
            return_order_line_gmt_create: r.created,
            return_order_line_gmt_modified: r.modified,
            is_need_refund: true,
          })),
        }));
        return ok({ result: { success: true, page_no: pageNo, page_size: size, total: found.length, items } });
      }
      case '/finance/transaction/details/get': {
        const start = params.start_time ?? '';
        const end = params.end_time ?? '';
        if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return refuse('1000011', 'Invalid date');
        if (Date.parse(end) - Date.parse(start) >= 180 * 24 * 60 * 60_000) return refuse('1000012', 'endTime - startTime must should be less than 180 days');
        const rows = [...seller.transactions]
          .filter(([orderId]) => !params.trade_order_id || orderId === params.trade_order_id)
          .flatMap(([orderId, list]) => list.map((row) => ({ ...row, order_no: orderId })))
          .filter((row) => row.transaction_date >= start && row.transaction_date <= end);
        const offset = Number(params.offset ?? 0);
        return ok({ data: rows.slice(offset, offset + Number(params.limit ?? 100)) });
      }
      case '/products/get': {
        const wanted: string[] = params.sku_seller_list ? JSON.parse(params.sku_seller_list) : [];
        const found = [...seller.products].filter(([, product]) => product.skus.some((s) => wanted.includes(s.SellerSku)));
        return ok({ data: { total_products: found.length, products: found.map(([item_id, product]) => ({ item_id, skus: product.skus })) } });
      }
      case '/product/price_quantity/update': {
        if (method !== 'POST') return refuse('InvalidMethod', 'POST only');
        const skus = [...(params.payload ?? '').matchAll(/<Sku>(.*?)<\/Sku>/gs)].map(([, inner]) =>
          Object.fromEntries([...inner!.matchAll(/<(\w+)>(.*?)<\/\1>/gs)].map(([, name, value]) => [name, value])),
        );
        if (skus.length === 0) return refuse('30', 'E030: Empty Request');
        if (skus.length > 50) return refuse('204', 'E204: Too many SKU in one request');
        for (const sku of skus) {
          const product = seller.products.get(sku.ItemId ?? '');
          if (!product?.skus.some((s) => s.SkuId === sku.SkuId)) return refuse('501', 'E501: Update product failed');
        }
        for (const sku of skus) {
          const found = seller.products.get(sku.ItemId!)!.skus.find((s) => s.SkuId === sku.SkuId)!;
          if (sku.Price !== undefined) found.price = Number(sku.Price);
          if (sku.Quantity !== undefined) found.quantity = Number(sku.Quantity);
        }
        return ok({ data: {} });
      }
      default:
        return refuse('InvalidApiPath', `Unknown path ${api}`);
    }
  }

  /**
   * Not Lazada's: what a buyer or Lazada does, asked for by hand to try the system. Lazada then
   * pushes the order to us, as it would; a finance transaction is only read, once a day.
   */
  async function byHand(path: string, body: Record<string, unknown>): Promise<Answer> {
    const sellerId = field(body, 'seller_id', sellers.size === 1 ? [...sellers.keys()][0] : undefined);
    const seller = sellers.get(sellerId);
    if (!seller) throw new ByHandMistake(`seller_id must be one of ${[...sellers.keys()].join(', ')}`);
    if (path === '/fake/orders') {
      // Not our counter: the system would take an order made again after a restart for the same.
      const order = fake.placeOrder(sellerId, { order_id: `${Date.now()}${nextId++}`, time: now(), lines: linesOf(body) });
      await fake.push(sellerId, order.order_id);
      return { body: { order_id: order.order_id, order_item_ids: seller.orders.get(order.order_id)!.items.map((item) => item.order_item_id) } };
    }
    const [, orderId, action] = /^\/fake\/orders\/([^/]+)\/(reverses|items|transactions)$/.exec(path) ?? [];
    const found = orderId ? seller.orders.get(orderId) : undefined;
    if (!action) throw new ByHandMistake(`Unknown path ${path}`);
    if (!found) throw new ByHandMistake(`Seller ${sellerId} has no order ${orderId}`);
    const itemOf = (id: string) => {
      const item = found.items.find((i) => i.order_item_id === id);
      if (!item) throw new ByHandMistake(`Order ${orderId} has no order item ${id}: ${found.items.map((i) => i.order_item_id).join(', ')}`);
      return item;
    };

    if (action === 'transactions') {
      const row: LazadaTransaction = {
        transaction_number: `FAKE-${Date.now()}-${nextId++}`,
        amount: amount(body, 'amount').toFixed(2),
        fee_name: field(body, 'fee_name'),
        transaction_type: field(body, 'fee_name'),
        paid_status: oneOf(body, 'paid_status', ['Paid', 'Not paid'] as const, 'Paid'),
        transaction_date: new Date(now() + MALAYSIA).toISOString().slice(0, 10),
      };
      fake.putTransaction(sellerId, found.order.order_id, row);
      return { body: { order_id: orderId, transaction_number: row.transaction_number } };
    }
    if (action === 'items') {
      const ids = body.order_item_ids === undefined ? found.items.map((i) => i.order_item_id) : body.order_item_ids;
      if (!Array.isArray(ids) || ids.length === 0) throw new ByHandMistake('order_item_ids must be a list of order item ids');
      for (const id of ids) itemOf(String(id));
      const status = oneOf(body, 'status', ITEM_STATUSES);
      fake.updateItems(sellerId, found.order.order_id, now(), status, ids.map(String));
      await fake.push(sellerId, found.order.order_id);
      return { body: { order_id: orderId, order_item_ids: ids, status } };
    }
    // A reverse order of one line: the buyer asks for a refund, a return or a cancellation, and Lazada decides.
    const reverseId = field(body, 'reverse_order_id', `RV${Date.now()}${nextId++}`);
    const before = seller.reverses.get(reverseId);
    const earlier = before?.lines[0];
    if (before && before.trade_order_id !== found.order.order_id) throw new ByHandMistake(`Reverse order ${reverseId} is of order ${before.trade_order_id}`);
    const item = itemOf(field(body, 'order_item_id', earlier?.trade_order_line_id ?? (found.items.length === 1 ? found.items[0]!.order_item_id : undefined)));
    if (earlier && earlier.trade_order_line_id !== item.order_item_id) throw new ByHandMistake(`Reverse order ${reverseId} is for order item ${earlier.trade_order_line_id}`);
    const line: LazadaReverseLine = {
      reverse_order_line_id: earlier?.reverse_order_line_id ?? `RL${Date.now()}${nextId++}`,
      trade_order_line_id: item.order_item_id,
      reverse_status: oneOf(body, 'status', REVERSE_STATUSES, earlier?.reverse_status ?? 'REFUND_INIT'),
      refund_amount: Math.round(amount(body, 'refund_amount', earlier ? earlier.refund_amount / 100 : Number(item.paid_price)) * 100),
    };
    fake.putReverse(sellerId, {
      reverse_order_id: reverseId,
      trade_order_id: found.order.order_id,
      request_type: oneOf(body, 'request_type', REQUEST_TYPES, before?.request_type ?? 'ONLY_REFUND'),
      time: now(),
      lines: [line],
    });
    await fake.push(sellerId, found.order.order_id, 10);
    return { body: { order_id: orderId, reverse_order_id: reverseId, reverse_order_line_id: line.reverse_order_line_id, status: line.reverse_status } };
  }

  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const url = new URL(request.url ?? '/', 'http://fake');
      const text = Buffer.concat(chunks).toString('utf8');
      const isJson = (request.headers['content-type'] ?? '').includes('json');
      let json: Record<string, unknown> = {};
      try {
        if (isJson) json = JSON.parse(text || '{}');
      } catch {
        // an empty body
      }
      handle(request.method ?? 'GET', url, new URLSearchParams(isJson ? '' : text), json)
        .catch((): Answer => ({ status: 500, body: { code: 'InternalError', type: 'ISP', message: 'Fake Lazada failed' } }))
        .then((answer: Answer) => {
          if (answer.html) {
            response.writeHead(answer.status ?? 200, { 'content-type': 'text/html' }).end(answer.html);
            return;
          }
          response.writeHead(answer.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body));
        });
    });
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  const fake: FakeLazada = {
    url: `http://127.0.0.1:${port}`,
    options,
    sellers,
    stats,
    addSeller(sellerId, name) {
      sellers.set(sellerId, { name, products: new Map(), orders: new Map(), reverses: new Map(), transactions: new Map() });
    },
    authorize(sellerId) {
      sellerOf(sellerId);
      const code = `0_${options.appKey}_${randomBytes(12).toString('hex')}`;
      codes.set(code, sellerId);
      return code;
    },
    addProduct(sellerId, sellerSkus) {
      const itemId = String(nextId++);
      sellerOf(sellerId).products.set(itemId, { skus: sellerSkus.map((SellerSku) => ({ SkuId: String(nextId++), SellerSku, price: null, quantity: null })) });
      return itemId;
    },
    placeOrder(sellerId, { order_id, time, paid = true, lines }) {
      const seller = sellerOf(sellerId);
      const items: LazadaItem[] = [];
      for (const { sku, quantity, price } of lines) {
        const found = [...seller.products.values()].flatMap((p) => p.skus).find((s) => s.SellerSku === sku);
        const unit = (price ?? found?.price ?? 0).toFixed(2);
        for (let i = 0; i < quantity; i++) {
          items.push({
            order_item_id: String(nextId++),
            order_id,
            sku,
            sku_id: found?.SkuId ?? '0',
            shop_sku: `${found?.SkuId ?? 0}-MY`,
            status: paid ? 'pending' : 'unpaid',
            item_price: unit,
            paid_price: unit,
            buyer_id: '700100200',
            payment_time: paid ? time : null,
            created_at: isoTime(time),
            updated_at: isoTime(time),
            reason: '',
            currency: 'MYR',
            is_digital: 1,
          });
        }
      }
      const address = { phone: '60123456789', address3: 'Selangor', country: 'Malaysia' };
      const order: LazadaOrder = {
        order_id,
        order_number: order_id,
        created_at: spacedTime(time),
        updated_at: spacedTime(time),
        price: items.reduce((sum, item) => sum + Number(item.item_price), 0).toFixed(2),
        items_count: items.length,
        statuses: [...new Set(items.map((item) => item.status))],
        customer_first_name: 'Nur Aisyah',
        customer_last_name: '',
        payment_method: 'MIXEDCARD',
        address_billing: address,
        address_shipping: address,
      };
      seller.orders.set(order_id, { order, items, updated: time });
      return order;
    },
    updateItems(sellerId, orderId, time, status, itemIds) {
      const found = sellerOf(sellerId).orders.get(orderId);
      if (!found) throw new Error(`No order ${orderId}`);
      for (const item of found.items) {
        if (itemIds && !itemIds.includes(item.order_item_id)) continue;
        Object.assign(item, { status, updated_at: isoTime(time) });
      }
      Object.assign(found.order, { statuses: [...new Set(found.items.map((item) => item.status))], updated_at: spacedTime(time) });
      found.updated = time;
    },
    putReverse(sellerId, { time, lines, ...reverse }) {
      const seller = sellerOf(sellerId);
      const before = seller.reverses.get(reverse.reverse_order_id);
      seller.reverses.set(reverse.reverse_order_id, { ...reverse, lines, created: before?.created ?? time, modified: time });
    },
    putTransaction(sellerId, orderId, row) {
      const list = sellerOf(sellerId).transactions.get(orderId) ?? [];
      sellerOf(sellerId).transactions.set(orderId, [...list.filter((r) => r.transaction_number !== row.transaction_number), row]);
    },
    async push(sellerId, orderId, messageType = 0) {
      const found = sellerOf(sellerId).orders.get(orderId)!;
      const body = JSON.stringify({
        seller_id: sellerId,
        message_type: messageType,
        data: { order_status: found.items[0]?.status ?? 'pending', trade_order_id: orderId, trade_order_line_id: found.items[0]?.order_item_id, status_update_time: Math.floor(found.updated / 1000) },
        timestamp: now(),
        site: 'lazada_my',
      });
      const signature = createHmac('sha256', options.appSecret).update(options.appKey + body).digest('hex');
      const answer = await fetch(options.callbackUrl, { method: 'POST', headers: { 'content-type': 'application/json', authorization: signature }, body });
      return answer.status;
    },
    refuseAccessTokens() {
      for (const token of accessTokens.values()) token.refused = true;
    },
    refuseRefreshTokens() {
      for (const token of refreshTokens.values()) token.refused = true;
    },
    slowRefresh(ms) {
      refreshDelayMs = ms;
    },
    failRefreshes(count) {
      failingRefreshes = count;
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  return fake;
}

/** What a person may set by hand, as Lazada names them. */
const ITEM_STATUSES = ['pending', 'ready_to_ship', 'shipped', 'delivered', 'canceled', 'returned', 'failed', 'lost'] as const;
const REQUEST_TYPES = ['ONLY_REFUND', 'RETURN', 'CANCEL'] as const;
const REVERSE_STATUSES = [
  'REQUEST_INITIATE', 'REFUND_INIT', 'CANCEL_INIT', 'RTM_INIT', 'RTM_RECEIVE_ITEM',
  'CANCEL_SUCCESS', 'CANCEL_REFUND_ISSUED', 'REFUND_PENDING', 'REFUND_SUCCESS', 'RTW_REFUND_PENDING',
  'REQUEST_REJECT', 'REQUEST_CANCEL', 'RTM_CANCELED', 'RTW_CANCELED', 'RTW_REJECT', 'REFUND_REJECTED',
] as const;
