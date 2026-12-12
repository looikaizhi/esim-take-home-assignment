import { Controller, HttpCode, Post, Req, UnauthorizedException } from '@nestjs/common';
import { z } from 'zod';
import { Database } from '../../shared/database.js';
import { MarketplaceOrders } from '../marketplace-orders.js';
import { LazadaApi } from './lazada-api.js';

const id = z.union([z.string(), z.number()]).transform(String);
const push = z.object({
  seller_id: id,
  message_type: z.number(),
  data: z.object({ trade_order_id: id.optional() }).loose().optional(),
});

/** Push types we act on: a trade order changed, or one of its reverse orders. Any other is answered, and ignored. */
const ORDER_MESSAGES = [0, 10];

/**
 * Lazada's pushes. A push only says that an order changed: we store that, and read the order
 * afresh in the background. Lazada wants HTTP 200 within 500 ms, and otherwise sends it again
 * every 30 minutes, 12 times at most.
 */
@Controller('webhooks/lazada')
export class LazadaPushController {
  constructor(
    private readonly database: Database,
    private readonly api: LazadaApi,
    private readonly orders: MarketplaceOrders,
  ) {}

  @Post()
  @HttpCode(200)
  async receive(@Req() request: { rawBody?: Buffer; headers: Record<string, unknown> }): Promise<void> {
    const raw = request.rawBody?.toString('utf8') ?? '';
    const authorization = request.headers.authorization;
    if (!this.api.isFromLazada(raw, typeof authorization === 'string' ? authorization : undefined)) throw new UnauthorizedException();
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return;
    }
    const parsed = push.safeParse(body);
    if (!parsed.success) return; // such as Lazada checking the address
    const { seller_id, message_type, data } = parsed.data;
    if (!ORDER_MESSAGES.includes(message_type) || !data?.trade_order_id) return;
    const shop = await this.database.shop.findFirst({ where: { channel: 'LAZADA', externalShopId: seller_id } });
    if (!shop) return; // not one of ours, or not authorized yet
    // If this fails, Lazada gets no 200, and sends it again.
    await this.orders.recordPush(shop, data.trade_order_id, raw);
  }
}
