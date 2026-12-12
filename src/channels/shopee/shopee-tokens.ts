import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import type { Shop } from '../../generated/prisma/client.js';
import { Clock } from '../../shared/clock.js';
import { Config } from '../../shared/config.js';
import { Database } from '../../shared/database.js';
import { ShopRefused, ShopTokens, type GrantedTokens } from '../shop-tokens.js';
import { ShopeeApi, ShopeeRefused, TOKEN_REFUSED } from './shopee-api.js';

/** Shopee's refresh token lasts 30 days, and can be used once. */
const REFRESH_TOKEN_LASTS_MS = 30 * 24 * 60 * 60_000;

const tokens = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expire_in: z.number().positive(),
});
const shopInfo = z.object({ expire_time: z.number().nullish() });
const redirect = z.object({ code: z.string().min(1), shop_id: z.coerce.number().int().positive(), state: z.string().min(1) });

/** Connects Shopee shops, and keeps their tokens fresh: an access token lasts 4 hours. */
@Injectable()
export class ShopeeTokens {
  private readonly logger = new Logger(ShopeeTokens.name);

  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly store: ShopTokens,
    private readonly api: ShopeeApi,
    private readonly config: Config,
  ) {}

  /** Where the seller authorizes us. Shopee sends them back to `back`, with this state as it was. */
  authorizationUrl(back: string, state: string): string {
    const query = new URLSearchParams({
      partner_id: String(this.config.shopee.partnerId),
      auth_type: 'seller',
      redirect_uri: back,
      response_type: 'code',
      state,
    });
    return `${this.config.shopee.authUrl}?${query}`;
  }

  /** What Shopee's redirect brings: the code, the shop, and our state. null when it is not that. */
  returnFromAuthorization(query: unknown): { code: string; shopeeShopId: number; state: string } | null {
    const parsed = redirect.safeParse(query);
    return parsed.success ? { code: parsed.data.code, shopeeShopId: parsed.data.shop_id, state: parsed.data.state } : null;
  }

  /** The seller has authorized us, and Shopee sent them back with this code: the shop is connected. */
  async authorize(shop: Shop, code: string, shopeeShopId: number): Promise<void> {
    const other = await this.database.shop.findFirst({
      where: { channel: 'SHOPEE', externalShopId: String(shopeeShopId), id: { not: shop.id } },
    });
    if (other) throw new ShopRefused(`That Shopee shop is ${other.code} already`);
    if (shop.externalShopId && shop.externalShopId !== String(shopeeShopId)) {
      throw new ShopRefused(`${shop.name} is another Shopee shop: authorize that one`);
    }
    // The code works once: the tokens are saved before anything else can fail.
    const granted = this.granted(await this.api.publicPost('/api/v2/auth/token/get', { code, shop_id: shopeeShopId }));
    await this.store.connect(shop, String(shopeeShopId), granted);
    try {
      const access = { shopId: shopeeShopId, accessToken: granted.accessToken };
      const { expire_time } = shopInfo.parse(await this.api.shopCall('GET', '/api/v2/shop/get_shop_info', access));
      await this.store.authorizationEnds(shop, expire_time ? new Date(expire_time * 1000) : null);
    } catch (error) {
      // Connected all the same; only the reminder before the authorization ends is missing.
      this.logger.error(`Reading when the authorization of shop ${shop.code} ends failed (${error instanceof Error ? error.name : 'unknown'})`);
    }
  }

  isConnected(shop: Shop): Promise<boolean> {
    return this.store.isConnected(shop);
  }

  /** Makes a call for the shop with its access token, refreshed and made again if Shopee refuses it. */
  call<T>(shop: Shop, call: (accessToken: string) => Promise<T>): Promise<T> {
    const refusedToken = (error: unknown) => error instanceof ShopeeRefused && TOKEN_REFUSED.includes(error.code);
    return this.store.call(shop, this.renew(shop), refusedToken, call);
  }

  /** Shopee has told us that the seller took the authorization back. */
  revoked(shop: Shop): Promise<void> {
    return this.store.revoked(shop);
  }

  /** Shopee refreshes by the refresh token and the shop's id: a refresh for this shop. */
  private renew(shop: Shop) {
    return async (refreshToken: string): Promise<GrantedTokens> => {
      const answer = await this.api.publicPost('/api/v2/auth/access_token/get', { refresh_token: refreshToken, shop_id: Number(shop.externalShopId) });
      return this.granted(answer);
    };
  }

  private granted(answer: unknown): GrantedTokens {
    const parsed = tokens.safeParse(answer);
    // Spent on an answer we cannot read: the code or refresh token is gone all the same.
    if (!parsed.success) throw new ShopeeRefused('unreadable_tokens', '');
    const now = this.clock.now().getTime();
    return {
      accessToken: parsed.data.access_token,
      refreshToken: parsed.data.refresh_token,
      accessExpiresAt: new Date(now + parsed.data.expire_in * 1000),
      refreshExpiresAt: new Date(now + REFRESH_TOKEN_LASTS_MS),
    };
  }
}
