import { createHmac, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { amount, ByHandMistake, byHandAnswer, count, field, linesOf, oneOf } from './by-hand.js';

/**
 * Shopee Open Platform v2, in one small process, for running without a partner account: the calls
 * this system makes, as Shopee's documents describe them. Its signature code is its own. It keeps
 * Shopee's rules that matter here: a refresh token works once, an access token can be refused, and
 * orders and returns are listed at most 15 days at a time.
 */

export interface FakeShopeeOptions {
  partnerId: number;
  partnerKey: string;
  /** Where pushes go: our /webhooks/shopee, as set in the Console. Can be set after the start. */
  callbackUrl: string;
  /** The address a push is signed with, when the one it is sent to is not the same, as behind a proxy. */
  signedUrl?: string;
  port?: number;
  /** Shopee's own time, in ms: tests give theirs. */
  now?: () => number;
}

export interface ShopeeLine {
  item_id: number;
  item_sku: string;
  model_id: number;
  model_sku: string;
  model_quantity_purchased: number;
  model_original_price: number;
  model_discounted_price: number;
}

export interface ShopeeOrder {
  order_sn: string;
  order_status: string;
  create_time: number;
  update_time: number;
  pay_time: number | null;
  total_amount: number;
  buyer_user_id: number;
  recipient_address: { name: string; phone: string; state: string; region: string };
  item_list: ShopeeLine[];
}

export interface ShopeeReturn {
  return_sn: string;
  order_sn: string;
  status: string;
  reason: string;
  text_reason: string;
  refund_amount: number;
  create_time: number;
  update_time: number;
  item: { item_id: number; model_id: number; amount: number; item_price: number }[];
}

interface FakeShop {
  name: string;
  items: Map<number, { item_sku: string; models: { model_id: number; model_sku: string; price: number | null; stock: number | null }[] }>;
  orders: Map<string, ShopeeOrder>;
  returns: Map<string, ShopeeReturn>;
  escrow: Map<string, number>;
}

export interface FakeShopee {
  readonly url: string;
  options: FakeShopeeOptions;
  readonly shops: Map<number, FakeShop>;
  readonly stats: { tokenGets: number; refreshes: number; calls: { path: string; shopId: number }[] };
  addShop(shopId: number, name: string): void;
  /** As if the seller had authorized us in Shopee: the code our redirect address gets. */
  authorize(shopId: number): string;
  /** A listing in Seller Centre: its parent SKU, and its options' SKUs. Returns its item id. */
  addListing(shopId: number, itemSku: string, modelSkus: string[]): number;
  /** A buyer orders these options, at their published prices unless given. */
  placeOrder(
    shopId: number,
    order: { order_sn: string; time: number; paid?: boolean; lines: { sku: string; quantity: number; price?: number }[]; total?: number },
  ): ShopeeOrder;
  /** The order changes, at this time. */
  updateOrder(shopId: number, orderSn: string, time: number, change: Partial<ShopeeOrder>): void;
  /** A return is opened or changes, at this time. */
  putReturn(shopId: number, ret: Omit<ShopeeReturn, 'update_time' | 'text_reason' | 'reason'> & { time: number; reason?: string }): void;
  setEscrow(shopId: number, orderSn: string, amount: number): void;
  /** Sends the order status push for this order, signed as Shopee signs it. Returns our status code. */
  push(shopId: number, orderSn: string, times?: number): Promise<number>;
  /** Shopee refuses the access tokens it gave so far. */
  refuseAccessTokens(): void;
  /** Shopee refuses the refresh tokens it gave so far, as when an authorization is taken back. */
  refuseRefreshTokens(): void;
  /** Refreshing takes this long. */
  slowRefresh(ms: number): void;
  /** The next refreshes answer with a server error, as Shopee does when it is down. */
  failRefreshes(count: number): void;
  close(): Promise<void>;
}

const ACCESS_LASTS_S = 4 * 60 * 60;
const MAX_WINDOW_S = 15 * 24 * 60 * 60;
const AUTH_LASTS_S = 365 * 24 * 60 * 60;

export async function startFakeShopee(options: FakeShopeeOptions): Promise<FakeShopee> {
  const shops = new Map<number, FakeShop>();
  const stats: FakeShopee['stats'] = { tokenGets: 0, refreshes: 0, calls: [] };
  const codes = new Map<string, number>();
  const accessTokens = new Map<string, { shopId: number; refused: boolean }>();
  const refreshTokens = new Map<string, { shopId: number; used: boolean; refused: boolean }>();
  let refreshDelayMs = 0;
  let failingRefreshes = 0;
  let nextId = 1_000;
  const now = () => Math.floor((options.now ?? Date.now)() / 1000);
  /** For what is made by hand: unlike our counter, not made again after a restart, which the system would take for the same. */
  const uniqueId = () => `${Date.now().toString(36)}${(nextId++).toString(36)}`.toUpperCase();

  const hmac = (text: string) => createHmac('sha256', options.partnerKey).update(text).digest('hex');
  const shopOf = (shopId: number) => {
    const shop = shops.get(shopId);
    if (!shop) throw new Error(`The fake Shopee has no shop ${shopId}`);
    return shop;
  };
  const grant = (shopId: number) => {
    const access = randomBytes(16).toString('hex');
    const refresh = randomBytes(16).toString('hex');
    accessTokens.set(access, { shopId, refused: false });
    refreshTokens.set(refresh, { shopId, used: false, refused: false });
    return { access_token: access, refresh_token: refresh, expire_in: ACCESS_LASTS_S, error: '', message: '', request_id: id() };
  };
  const id = () => randomBytes(8).toString('hex');
  const ok = (response: unknown) => ({ error: '', message: '', request_id: id(), response });
  const refuse = (error: string, message: string) => ({ status: 403, body: { error, message, request_id: id() } });

  type Answer = { status?: number; body?: unknown; html?: string };
  async function handle(method: string, url: URL, body: Record<string, unknown>): Promise<Answer> {
    const path = url.pathname;
    const q = url.searchParams;

    if (path === '/auth') {
      const redirect = q.get('redirect_uri') ?? '';
      const state = q.get('state') ?? '';
      const links = [...shops].map(([shopId, shop]) => {
        const code = randomBytes(16).toString('hex');
        codes.set(code, shopId);
        const back = `${redirect}${redirect.includes('?') ? '&' : '?'}code=${code}&shop_id=${shopId}${state ? `&state=${encodeURIComponent(state)}` : ''}`;
        return `<li><a href="${back}">${shop.name} (${shopId})</a></li>`;
      });
      return { html: `<!doctype html><title>Fake Shopee</title><h1>Authorize this App</h1><p>Pick the shop:</p><ul>${links.join('')}</ul>` };
    }

    if (path.startsWith('/fake/') && method === 'POST') return byHandAnswer(body, (fields) => byHand(path, fields));

    const timestamp = q.get('timestamp') ?? '';
    if (q.get('partner_id') !== String(options.partnerId)) return refuse('error_param', 'Wrong partner_id');

    if (path === '/api/v2/auth/token/get') {
      if (q.get('sign') !== hmac(`${options.partnerId}${path}${timestamp}`)) return refuse('error_sign', 'Wrong sign');
      const shopId = codes.get(String(body.code));
      if (shopId === undefined || shopId !== body.shop_id) return refuse('error_param', 'Invalid code');
      codes.delete(String(body.code));
      stats.tokenGets++;
      return { body: grant(shopId) };
    }
    if (path === '/api/v2/auth/access_token/get') {
      if (q.get('sign') !== hmac(`${options.partnerId}${path}${timestamp}`)) return refuse('error_sign', 'Wrong sign');
      stats.refreshes++;
      if (failingRefreshes > 0) {
        failingRefreshes--;
        return { status: 503, body: { error: 'error_server', message: 'Service unavailable' } };
      }
      if (refreshDelayMs) await new Promise((resolve) => setTimeout(resolve, refreshDelayMs));
      const token = refreshTokens.get(String(body.refresh_token));
      if (!token || token.used || token.refused || token.shopId !== body.shop_id) return refuse('error_param', 'Invalid refresh_token');
      token.used = true;
      return { body: { ...grant(token.shopId), shop_id: token.shopId, partner_id: options.partnerId } };
    }

    // A shop's call.
    const shopId = Number(q.get('shop_id'));
    const accessToken = q.get('access_token') ?? '';
    if (q.get('sign') !== hmac(`${options.partnerId}${path}${timestamp}${accessToken}${shopId}`)) return refuse('error_sign', 'Wrong sign');
    const token = accessTokens.get(accessToken);
    if (!token || token.refused || token.shopId !== shopId) return refuse('error_auth', 'Invalid access_token.');
    const shop = shopOf(shopId);
    stats.calls.push({ path, shopId });
    const number = (name: string) => Number(q.get(name));
    const window = (from: string, to: string) => {
      if (!q.has(from)) return null;
      if (number(to) - number(from) > MAX_WINDOW_S) throw Object.assign(new Error(), { refused: refuse('error_param', `${from} and ${to} are more than 15 days apart`) });
      return [number(from), number(to)] as const;
    };

    switch (path) {
      case '/api/v2/shop/get_shop_info':
        return { body: { error: '', message: '', request_id: id(), shop_name: shop.name, region: 'MY', status: 'NORMAL', auth_time: now(), expire_time: now() + AUTH_LASTS_S } };
      case '/api/v2/order/get_order_list': {
        if (q.get('time_range_field') !== 'update_time' && q.get('time_range_field') !== 'create_time') return refuse('error_param', 'Wrong time_range_field');
        const field = q.get('time_range_field') as 'update_time' | 'create_time';
        const [from, to] = window('time_from', 'time_to')!;
        const found = [...shop.orders.values()].filter((o) => o[field] >= from && o[field] <= to).sort((a, b) => a.order_sn.localeCompare(b.order_sn));
        const start = Number(q.get('cursor') || 0);
        const size = number('page_size');
        if (!(size >= 1 && size <= 100)) return refuse('error_param', 'Wrong page_size');
        const page = found.slice(start, start + size);
        const more = start + size < found.length;
        return { body: ok({ more, next_cursor: more ? String(start + size) : '', order_list: page.map((o) => ({ order_sn: o.order_sn })) }) };
      }
      case '/api/v2/order/get_order_detail': {
        const wanted = (q.get('order_sn_list') ?? '').split(',');
        return { body: ok({ order_list: wanted.flatMap((sn) => (shop.orders.has(sn) ? [shop.orders.get(sn)] : [])) }) };
      }
      case '/api/v2/returns/get_return_list': {
        const created = window('create_time_from', 'create_time_to');
        const updated = window('update_time_from', 'update_time_to');
        const found = [...shop.returns.values()]
          .filter((r) => !created || (r.create_time >= created[0] && r.create_time <= created[1]))
          .filter((r) => !updated || (r.update_time >= updated[0] && r.update_time <= updated[1]))
          .sort((a, b) => a.return_sn.localeCompare(b.return_sn));
        const size = number('page_size');
        const start = (number('page_no') - 1) * size;
        return { body: ok({ more: start + size < found.length, return: found.slice(start, start + size) }) };
      }
      case '/api/v2/payment/get_escrow_detail': {
        const sn = q.get('order_sn') ?? '';
        if (!shop.orders.has(sn)) return refuse('error_not_found', 'Order not found');
        return { body: ok({ order_sn: sn, order_income: { escrow_amount: shop.escrow.get(sn) ?? 0 } }) };
      }
      case '/api/v2/product/search_item': {
        const found = [...shop.items].filter(([, item]) => item.item_sku === q.get('item_sku')).map(([itemId]) => itemId);
        return { body: ok({ item_id_list: found, total_count: found.length, next_offset: '' }) };
      }
      case '/api/v2/product/get_model_list': {
        const item = shop.items.get(number('item_id'));
        if (!item) return refuse('error_item_not_found', 'Item not found');
        return { body: ok({ tier_variation: [], model: item.models.map(({ model_id, model_sku }) => ({ model_id, model_sku })) }) };
      }
      case '/api/v2/product/update_price':
      case '/api/v2/product/update_stock': {
        if (method !== 'POST') return refuse('error_param', 'POST only');
        const item = shop.items.get(Number(body.item_id));
        if (!item) return refuse('error_item_not_found', 'Item not found');
        const list = (path.endsWith('price') ? body.price_list : body.stock_list) as { model_id: number; original_price?: number; seller_stock?: { stock: number }[] }[];
        const success_list: unknown[] = [];
        const failure_list: unknown[] = [];
        for (const change of list) {
          const model = item.models.find((m) => m.model_id === change.model_id);
          if (!model) {
            failure_list.push({ model_id: change.model_id, failed_reason: 'Model not found' });
            continue;
          }
          if (path.endsWith('price')) model.price = change.original_price!;
          else model.stock = change.seller_stock![0]!.stock;
          success_list.push(change);
        }
        return { body: ok({ success_list, failure_list }) };
      }
      default:
        return refuse('error_not_found', `Unknown path ${path}`);
    }
  }

  /**
   * Not Shopee's: what a buyer or Shopee does, asked for by hand to try the system. Shopee then
   * pushes the order to us, as it would.
   */
  async function byHand(path: string, body: Record<string, unknown>): Promise<Answer> {
    const shopId = Number(body.shop_id);
    const shop = shops.get(shopId);
    if (!shop) throw new ByHandMistake(`shop_id must be one of ${[...shops.keys()].join(', ')}`);
    if (path === '/fake/orders') {
      const order = fake.placeOrder(shopId, { order_sn: `FAKE${uniqueId()}`, time: now(), lines: linesOf(body) });
      await fake.push(shopId, order.order_sn);
      return { body: { order_sn: order.order_sn } };
    }
    const [, orderSn, action] = /^\/fake\/orders\/([^/]+)\/(returns|cancel|complete)$/.exec(path) ?? [];
    const order = orderSn ? shop.orders.get(orderSn) : undefined;
    if (!action) throw new ByHandMistake(`Unknown path ${path}`);
    if (!order) throw new ByHandMistake(`Shop ${shopId} has no order ${orderSn}`);
    let answer: Record<string, unknown> = { order_sn: order.order_sn };
    if (action === 'returns') {
      const returnSn = field(body, 'return_sn', `R${uniqueId()}`);
      const before = shop.returns.get(returnSn);
      if (before && before.order_sn !== order.order_sn) throw new ByHandMistake(`Return ${returnSn} is of order ${before.order_sn}`);
      // A change keeps the return's option, quantity, amount and status unless said.
      const sameItems = before !== undefined && body.sku === undefined && body.quantity === undefined;
      const item = sameItems ? before.item : [returnedLine(order, body, before)];
      const status = oneOf(body, 'status', RETURN_STATUSES, before?.status ?? 'REQUESTED');
      fake.putReturn(shopId, {
        return_sn: returnSn,
        order_sn: order.order_sn,
        status,
        refund_amount: amount(body, 'refund_amount', sameItems ? before.refund_amount : Math.round(item[0]!.item_price * item[0]!.amount * 100) / 100),
        create_time: before?.create_time ?? now(),
        time: now(),
        item,
      });
      answer = { ...answer, return_sn: returnSn, status };
      fake.updateOrder(shopId, order.order_sn, now(), {});
    } else if (action === 'cancel') {
      fake.updateOrder(shopId, order.order_sn, now(), { order_status: 'CANCELLED' });
    } else {
      fake.setEscrow(shopId, order.order_sn, amount(body, 'escrow'));
      fake.updateOrder(shopId, order.order_sn, now(), { order_status: 'COMPLETED' });
    }
    await fake.push(shopId, order.order_sn);
    return { body: answer };
  }

  /** The option and quantity a return by hand is for: the order's only option, or the one said. */
  function returnedLine(order: ShopeeOrder, body: Record<string, unknown>, before?: ShopeeReturn) {
    const earlier = before && order.item_list.find((l) => l.model_id === before.item[0]?.model_id);
    const only = order.item_list.length === 1 ? order.item_list[0]!.model_sku : undefined;
    const sku = field(body, 'sku', earlier?.model_sku ?? only);
    const line = order.item_list.find((l) => l.model_sku === sku);
    if (!line) throw new ByHandMistake(`Order ${order.order_sn} has no ${sku}`);
    const quantity = count(body, 'quantity', before?.item[0]?.amount ?? 1);
    if (quantity > line.model_quantity_purchased) throw new ByHandMistake(`Order ${order.order_sn} has ${line.model_quantity_purchased} of ${sku}`);
    return { item_id: line.item_id, model_id: line.model_id, amount: quantity, item_price: line.model_discounted_price };
  }

  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const url = new URL(request.url ?? '/', 'http://fake');
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch {
        // an empty body
      }
      handle(request.method ?? 'GET', url, body)
        .catch((error: { refused?: Answer }): Answer => error.refused ?? { status: 500, body: { error: 'error_server', message: 'Fake Shopee failed' } })
        .then((answer: Answer) => {
          if (answer.html) {
            response.writeHead(200, { 'content-type': 'text/html' }).end(answer.html);
            return;
          }
          response.writeHead(answer.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body));
        });
    });
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  const fake: FakeShopee = {
    url: `http://127.0.0.1:${port}`,
    options,
    shops,
    stats,
    addShop(shopId, name) {
      shops.set(shopId, { name, items: new Map(), orders: new Map(), returns: new Map(), escrow: new Map() });
    },
    authorize(shopId) {
      shopOf(shopId);
      const code = randomBytes(16).toString('hex');
      codes.set(code, shopId);
      return code;
    },
    addListing(shopId, itemSku, modelSkus) {
      const itemId = nextId++;
      shopOf(shopId).items.set(itemId, {
        item_sku: itemSku,
        models: modelSkus.map((model_sku) => ({ model_id: nextId++, model_sku, price: null, stock: null })),
      });
      return itemId;
    },
    placeOrder(shopId, { order_sn, time, paid = true, lines, total }) {
      const shop = shopOf(shopId);
      const item_list = lines.map(({ sku, quantity, price }) => {
        const found = [...shop.items].flatMap(([item_id, item]) => item.models.filter((m) => m.model_sku === sku).map((m) => ({ item_id, item, model: m })))[0];
        const unit = price ?? found?.model.price ?? 0;
        return {
          item_id: found?.item_id ?? 0,
          item_sku: found?.item.item_sku ?? '',
          model_id: found?.model.model_id ?? 0,
          model_sku: sku,
          model_quantity_purchased: quantity,
          model_original_price: unit,
          model_discounted_price: unit,
        };
      });
      const sum = item_list.reduce((s, l) => s + l.model_discounted_price * l.model_quantity_purchased, 0);
      const order: ShopeeOrder = {
        order_sn,
        order_status: paid ? 'READY_TO_SHIP' : 'UNPAID',
        create_time: time,
        update_time: time,
        pay_time: paid ? time : null,
        total_amount: total ?? Math.round(sum * 100) / 100,
        buyer_user_id: 9193214,
        recipient_address: { name: 'Nur Aisyah', phone: '60123456789', state: 'Selangor', region: 'MY' },
        item_list,
      };
      shop.orders.set(order_sn, order);
      return order;
    },
    updateOrder(shopId, orderSn, time, change) {
      const order = shopOf(shopId).orders.get(orderSn);
      if (!order) throw new Error(`No order ${orderSn}`);
      Object.assign(order, change, { update_time: time });
    },
    putReturn(shopId, { time, reason, ...ret }) {
      const shop = shopOf(shopId);
      const before = shop.returns.get(ret.return_sn);
      shop.returns.set(ret.return_sn, { reason: reason ?? 'CHANGE_MIND', text_reason: 'Changed my mind', ...before, ...ret, update_time: time });
    },
    setEscrow(shopId, orderSn, amount) {
      shopOf(shopId).escrow.set(orderSn, amount);
    },
    async push(shopId, orderSn, times = 1) {
      const order = shopOf(shopId).orders.get(orderSn)!;
      const body = JSON.stringify({ shop_id: shopId, code: 3, timestamp: now(), data: { ordersn: orderSn, status: order.order_status, update_time: order.update_time } });
      let status = 0;
      for (let i = 0; i < times; i++) {
        const answer = await fetch(options.callbackUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: hmac(`${options.signedUrl ?? options.callbackUrl}|${body}`) },
          body,
        });
        status = answer.status;
      }
      return status;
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

/** A return's statuses, as Shopee names those we follow. */
const RETURN_STATUSES = ['REQUESTED', 'ACCEPTED', 'CANCELLED', 'CLOSED'] as const;
