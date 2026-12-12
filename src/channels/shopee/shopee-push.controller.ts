import { Controller, HttpCode, Post, Req, UnauthorizedException } from '@nestjs/common';
import { z } from 'zod';
import { Config } from '../../shared/config.js';
import { Database } from '../../shared/database.js';
import { MarketplaceOrders } from '../marketplace-orders.js';
import { ShopeeApi } from './shopee-api.js';
import { ShopeeTokens } from './shopee-tokens.js';

const push = z.object({
  shop_id: z.number().optional(),
  code: z.number(),
  // An order's push names the order ordersn; order_sn, as the API calls it, is taken too.
  data: z.object({ ordersn: z.string().min(1).optional(), order_sn: z.string().min(1).optional() }).optional(),
});

/** Push codes we act on. Any other is answered, and ignored. */
const ORDER_STATUS = 3;
const ORDER_TRACKING_NO = 4;
const AUTHORIZATION_CANCELED = 2;

/**
 * Shopee's pushes. A push only says that an order changed: we store that, and read the order
 * afresh. Shopee counts any 2xx answer with an empty body as received.
 */
@Controller('webhooks/shopee')
export class ShopeePushController {
  constructor(
    private readonly database: Database,
    private readonly config: Config,
    private readonly api: ShopeeApi,
    private readonly tokens: ShopeeTokens,
    private readonly orders: MarketplaceOrders,
  ) {}

  @Post()
  @HttpCode(204)
  async receive(@Req() request: { rawBody?: Buffer; headers: Record<string, unknown> }): Promise<void> {
    const raw = request.rawBody?.toString('utf8') ?? '';
    const authorization = request.headers.authorization;
    // Signed over our own address, as the Console has it.
    const url = `${this.config.publicUrl}/webhooks/shopee`;
    if (!this.api.isFromShopee(url, raw, typeof authorization === 'string' ? authorization : undefined)) {
      throw new UnauthorizedException();
    }
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return;
    }
    const parsed = push.safeParse(body);
    if (!parsed.success || parsed.data.shop_id === undefined) return; // such as Shopee checking the address
    const { shop_id, code, data } = parsed.data;
    const shop = await this.database.shop.findFirst({ where: { channel: 'SHOPEE', externalShopId: String(shop_id) } });
    if (!shop) return; // not one of ours, or not authorized yet

    if (code === AUTHORIZATION_CANCELED) return this.tokens.revoked(shop);
    const orderSn = data?.ordersn ?? data?.order_sn;
    if ((code === ORDER_STATUS || code === ORDER_TRACKING_NO) && orderSn !== undefined) {
      // If this fails, Shopee gets no 2xx, and sends it again.
      await this.orders.recordPush(shop, orderSn, raw);
    }
  }
}
