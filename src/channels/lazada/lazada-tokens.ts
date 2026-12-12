import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Shop } from '../../generated/prisma/client.js';
import { Clock } from '../../shared/clock.js';
import { Config } from '../../shared/config.js';
import { Database } from '../../shared/database.js';
import { ShopRefused, ShopTokens, type GrantedTokens } from '../shop-tokens.js';
import { LazadaApi, LazadaRefused, TOKEN_REFUSED } from './lazada-api.js';

/** Our shops are in Malaysia. */
const COUNTRY = 'my';

const seconds = z.union([z.number(), z.string().regex(/^\d+$/)]).transform(Number).pipe(z.number().positive());
const sellers = z.array(z.object({ country: z.string(), seller_id: z.union([z.string(), z.number()]).transform(String) }));
const tokens = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: seconds,
  refresh_expires_in: seconds,
  // GenerateAccessToken names it country_user_info; RefreshAccessToken, country_user_info_list.
  country_user_info: sellers.optional(),
  country_user_info_list: sellers.optional(),
});
const redirect = z.object({ code: z.string().min(1), state: z.string().min(1) });

/**
 * Connects Lazada shops, and keeps their tokens fresh. Lazada gives an access token for days, and a
 * refresh token that a refresh does not extend (50 days in Lazada's example): then the seller must
 * authorize us again, so the end of the refresh token is the end of the authorization.
 */
@Injectable()
export class LazadaTokens {
  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly store: ShopTokens,
    private readonly api: LazadaApi,
    private readonly config: Config,
  ) {}

  /** Where the seller authorizes us. Lazada sends them back to `back`, with this state as it was. */
  authorizationUrl(back: string, state: string): string {
    const query = new URLSearchParams({
      response_type: 'code',
      force_auth: 'true',
      redirect_uri: back,
      client_id: this.config.lazada.appKey,
      state,
    });
    return `${this.config.lazada.authUrl}/oauth/authorize?${query}`;
  }

  /** What Lazada's redirect brings: the code and our state. null when it is not that. */
  returnFromAuthorization(query: unknown): { code: string; state: string } | null {
    const parsed = redirect.safeParse(query);
    return parsed.success ? parsed.data : null;
  }

  /**
   * The seller has authorized us, and Lazada sent them back with this code. Which shop it is shows
   * only in the tokens: one that is another of ours is refused, and its tokens are not kept.
   */
  async authorize(shop: Shop, code: string): Promise<void> {
    const answer = this.read(await this.api.authCall('/auth/token/create', { code }));
    const sellerId = sellerOf(answer);
    const other = await this.database.shop.findFirst({ where: { channel: 'LAZADA', externalShopId: sellerId, id: { not: shop.id } } });
    if (other) throw new ShopRefused(`That Lazada shop is ${other.code} already`);
    if (shop.externalShopId && shop.externalShopId !== sellerId) throw new ShopRefused(`${shop.name} is another Lazada shop: authorize that one`);
    await this.store.connect(shop, sellerId, this.granted(answer));
  }

  isConnected(shop: Shop): Promise<boolean> {
    return this.store.isConnected(shop);
  }

  /** Makes a call for the shop with its access token, refreshed and made again if Lazada refuses it. */
  call<T>(shop: Shop, call: (accessToken: string) => Promise<T>): Promise<T> {
    const refusedToken = (error: unknown) => error instanceof LazadaRefused && TOKEN_REFUSED.includes(error.code);
    return this.store.call(shop, this.renew, refusedToken, call);
  }

  // A property, as it needs nothing of the shop: Lazada refreshes by the refresh token alone.
  private readonly renew = async (refreshToken: string): Promise<GrantedTokens> =>
    this.granted(this.read(await this.api.authCall('/auth/token/refresh', { refresh_token: refreshToken })));

  private read(answer: unknown): Tokens {
    const parsed = tokens.safeParse(answer);
    // Spent on an answer we cannot read: the code is gone all the same.
    if (!parsed.success) throw new LazadaRefused('unreadable_tokens', '');
    return parsed.data;
  }

  private granted(answer: Tokens): GrantedTokens {
    const now = this.clock.now().getTime();
    const refreshExpiresAt = new Date(now + answer.refresh_expires_in * 1000);
    return {
      accessToken: answer.access_token,
      refreshToken: answer.refresh_token,
      accessExpiresAt: new Date(now + answer.expires_in * 1000),
      refreshExpiresAt,
      authExpiresAt: refreshExpiresAt,
    };
  }
}

type Tokens = z.infer<typeof tokens>;

/** Lazada's id of the seller: the Malaysian one, if the account has several countries. */
function sellerOf(answer: Tokens): string {
  const list = answer.country_user_info ?? answer.country_user_info_list ?? [];
  const seller = list.find((info) => info.country.toLowerCase() === COUNTRY) ?? list[0];
  if (!seller) throw new LazadaRefused('unreadable_tokens', 'No seller in the answer');
  return seller.seller_id;
}
