import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import type { Shop } from '../../generated/prisma/client.js';
import { Clock } from '../../shared/clock.js';
import { Config } from '../../shared/config.js';
import { Database } from '../../shared/database.js';
import { Secrets } from '../../shared/secrets.js';
import { ShopeeApi, ShopeeRefused } from './shopee-api.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** A token this close to its end is refreshed first, so that it does not end during a call. */
const REFRESH_BEFORE = 5 * MINUTE;
/** Shopee's refresh token lasts 30 days, and can be used once. */
const REFRESH_TOKEN_LASTS = 30 * DAY;

/** A shop cannot be connected as asked. */
export class ShopRefused extends Error {}

/** The shop must be authorized again by its seller, in Shopee: until then nothing can be read or sent. */
export class ShopNeedsAuthorization extends Error {
  constructor(shop: { code: string }) {
    super(`Shop ${shop.code} needs to be authorized in Shopee`);
  }
}

const tokens = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expire_in: z.number().positive(),
});
const shopInfo = z.object({ expire_time: z.number().nullish() });
const redirect = z.object({ code: z.string().min(1), shop_id: z.coerce.number().int().positive(), state: z.string().min(1) });

/**
 * Each Shopee shop's tokens, kept encrypted. An access token lasts 4 hours; it is refreshed with
 * the refresh token, which works only once. So a refresh holds the lock on its credential's row
 * and checks again once it has it: two processes refresh a shop once between them. This is the one
 * call made inside a transaction, as it must not be lost between the call and the commit.
 */
@Injectable()
export class ShopeeTokens {
  private readonly logger = new Logger(ShopeeTokens.name);

  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly secrets: Secrets,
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
    const granted = tokens.parse(await this.api.publicPost('/api/v2/auth/token/get', { code, shop_id: shopeeShopId }));
    await this.database.$transaction(async (tx) => {
      await tx.shop.update({ where: { id: shop.id }, data: { externalShopId: String(shopeeShopId) } });
      const sealed = { ...this.sealed(granted), status: 'ACTIVE' as const };
      await tx.shopCredential.upsert({ where: { shopId: shop.id }, create: { shopId: shop.id, ...sealed }, update: sealed });
    });
    try {
      const access = { shopId: shopeeShopId, accessToken: granted.access_token };
      const { expire_time } = shopInfo.parse(await this.api.shopCall('GET', '/api/v2/shop/get_shop_info', access));
      await this.database.shopCredential.update({
        where: { shopId: shop.id },
        data: { authExpiresAt: expire_time ? new Date(expire_time * 1000) : null },
      });
    } catch (error) {
      // Connected all the same; only the reminder before the authorization ends is missing.
      this.logger.error(`Reading when the authorization of shop ${shop.code} ends failed (${error instanceof Error ? error.name : 'unknown'})`);
    }
  }

  /** Whether the shop can be called at all. */
  async isConnected(shop: Shop): Promise<boolean> {
    const credential = await this.database.shopCredential.findUnique({ where: { shopId: shop.id } });
    return credential?.status === 'ACTIVE' && shop.externalShopId !== null;
  }

  /** An access token that lasts a while yet. */
  async accessToken(shop: Shop): Promise<string> {
    const credential = await this.database.shopCredential.findUnique({ where: { shopId: shop.id } });
    if (credential?.status !== 'ACTIVE') throw new ShopNeedsAuthorization(shop);
    if (credential.accessExpiresAt.getTime() - this.clock.now().getTime() > REFRESH_BEFORE) {
      return this.secrets.decrypt(credential.accessTokenEnc, credential.keyVersion);
    }
    return this.refresh(shop);
  }

  /**
   * A new access token. With the token Shopee has just refused, only one other than that: another
   * process may have refreshed it meanwhile.
   */
  async refresh(shop: Shop, refused?: string): Promise<string> {
    const outcome = await this.database.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "ShopCredential" WHERE "shopId" = ${shop.id} FOR UPDATE`;
        const credential = await tx.shopCredential.findUnique({ where: { shopId: shop.id } });
        if (credential?.status !== 'ACTIVE') return 'needs authorization';
        const current = this.secrets.decrypt(credential.accessTokenEnc, credential.keyVersion);
        const lasts = credential.accessExpiresAt.getTime() - this.clock.now().getTime() > REFRESH_BEFORE;
        if (lasts && current !== refused) return { token: current };
        if (credential.refreshExpiresAt <= this.clock.now()) {
          await tx.shopCredential.update({ where: { shopId: shop.id }, data: { status: 'NEEDS_REAUTH' } });
          return 'needs authorization';
        }
        let granted;
        try {
          const refreshToken = this.secrets.decrypt(credential.refreshTokenEnc, credential.keyVersion);
          const answer = await this.api.publicPost('/api/v2/auth/access_token/get', { refresh_token: refreshToken, shop_id: Number(shop.externalShopId) });
          granted = tokens.safeParse(answer).data;
          // Spent on an answer we cannot read: the refresh token is gone all the same.
          if (!granted) throw new ShopeeRefused('unreadable_tokens', '');
        } catch (error) {
          // Not reached: nothing changes, and the same refresh token is tried again later.
          if (!(error instanceof ShopeeRefused)) throw error;
          this.logger.error(`Refreshing the token of shop ${shop.code} was refused (${error.code})`);
          await tx.shopCredential.update({ where: { shopId: shop.id }, data: { status: 'NEEDS_REAUTH' } });
          return 'needs authorization';
        }
        await tx.shopCredential.update({ where: { shopId: shop.id }, data: this.sealed(granted) });
        return { token: granted.access_token };
      },
      { timeout: 30_000 },
    );
    if (outcome === 'needs authorization') throw new ShopNeedsAuthorization(shop);
    return outcome.token;
  }

  /** Shopee has told us that the seller took the authorization back. */
  async revoked(shop: Shop): Promise<void> {
    await this.database.shopCredential.updateMany({ where: { shopId: shop.id }, data: { status: 'NEEDS_REAUTH' } });
  }

  private sealed(granted: z.infer<typeof tokens>) {
    const now = this.clock.now().getTime();
    return {
      accessTokenEnc: this.secrets.encrypt(granted.access_token),
      refreshTokenEnc: this.secrets.encrypt(granted.refresh_token),
      accessExpiresAt: new Date(now + granted.expire_in * 1000),
      refreshExpiresAt: new Date(now + REFRESH_TOKEN_LASTS),
      keyVersion: this.secrets.keyVersion,
    };
  }
}
