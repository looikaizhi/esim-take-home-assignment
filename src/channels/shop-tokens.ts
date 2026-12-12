import { Injectable, Logger } from '@nestjs/common';
import type { Shop } from '../generated/prisma/client.js';
import { Clock } from '../shared/clock.js';
import { Database } from '../shared/database.js';
import { Secrets } from '../shared/secrets.js';
import { PlatformRefused } from './platform-refused.js';

/** A token this close to its end is refreshed first, so that it does not end during a call. */
const REFRESH_BEFORE = 5 * 60_000;

/** A shop cannot be connected as asked. */
export class ShopRefused extends Error {}

/** The shop must be authorized again by its seller: until then nothing can be read or sent. */
export class ShopNeedsAuthorization extends Error {
  constructor(shop: { code: string }) {
    super(`Shop ${shop.code} needs to be authorized by its seller`);
  }
}

/** Tokens a platform has given us for a shop, and when they end. */
export interface GrantedTokens {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: Date;
  refreshExpiresAt: Date;
  /** When the seller's authorization ends, if the platform says so with the tokens. */
  authExpiresAt?: Date;
}

/** Gets new tokens with a refresh token. Throws PlatformRefused when the platform will not. */
export type Renew = (refreshToken: string) => Promise<GrantedTokens>;

/**
 * Each Shopee or Lazada shop's tokens, kept encrypted. A refresh holds the lock on its credential's
 * row and checks again once it has it: two processes refresh a shop once between them, which
 * matters where a refresh token works only once. This is the one call made inside a transaction,
 * as new tokens must not be lost between the call and the commit.
 */
@Injectable()
export class ShopTokens {
  private readonly logger = new Logger(ShopTokens.name);

  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly secrets: Secrets,
  ) {}

  /** The seller has authorized us: the shop is that one on the platform, and connected. */
  async connect(shop: Shop, externalShopId: string, granted: GrantedTokens): Promise<void> {
    await this.database.$transaction(async (tx) => {
      await tx.shop.update({ where: { id: shop.id }, data: { externalShopId } });
      const sealed = { ...this.sealed(granted), status: 'ACTIVE' as const };
      await tx.shopCredential.upsert({ where: { shopId: shop.id }, create: { shopId: shop.id, ...sealed }, update: sealed });
    });
  }

  async authorizationEnds(shop: Shop, at: Date | null): Promise<void> {
    await this.database.shopCredential.update({ where: { shopId: shop.id }, data: { authExpiresAt: at } });
  }

  /** Whether the shop can be called at all. */
  async isConnected(shop: Shop): Promise<boolean> {
    const credential = await this.database.shopCredential.findUnique({ where: { shopId: shop.id } });
    return credential?.status === 'ACTIVE' && shop.externalShopId !== null;
  }

  /**
   * Makes a call for the shop with its access token. A token the platform refuses (`isRefusedToken`)
   * is refreshed, and the call made once more.
   */
  async call<T>(shop: Shop, renew: Renew, isRefusedToken: (error: unknown) => boolean, call: (accessToken: string) => Promise<T>): Promise<T> {
    if (!shop.externalShopId) throw new ShopNeedsAuthorization(shop);
    const accessToken = await this.accessToken(shop, renew);
    try {
      return await call(accessToken);
    } catch (error) {
      if (!isRefusedToken(error)) throw error;
      return call(await this.refresh(shop, renew, accessToken));
    }
  }

  /** An access token that lasts a while yet. */
  async accessToken(shop: Shop, renew: Renew): Promise<string> {
    const credential = await this.database.shopCredential.findUnique({ where: { shopId: shop.id } });
    if (credential?.status !== 'ACTIVE') throw new ShopNeedsAuthorization(shop);
    if (credential.accessExpiresAt.getTime() - this.clock.now().getTime() > REFRESH_BEFORE) {
      return this.secrets.decrypt(credential.accessTokenEnc, credential.keyVersion);
    }
    return this.refresh(shop, renew);
  }

  /**
   * A new access token. With the token the platform has just refused, only one other than that:
   * another process may have refreshed it meanwhile. A refusal means the seller must authorize us
   * again; a platform that cannot be reached changes nothing, and is tried again later.
   */
  async refresh(shop: Shop, renew: Renew, refused?: string): Promise<string> {
    const outcome = await this.database.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "ShopCredential" WHERE "shopId" = ${shop.id} FOR UPDATE`;
        const credential = await tx.shopCredential.findUnique({ where: { shopId: shop.id } });
        if (credential?.status !== 'ACTIVE') return 'needs authorization';
        const current = this.secrets.decrypt(credential.accessTokenEnc, credential.keyVersion);
        const lasts = credential.accessExpiresAt.getTime() - this.clock.now().getTime() > REFRESH_BEFORE;
        if (lasts && current !== refused) return { token: current };
        if (credential.refreshExpiresAt <= this.clock.now()) {
          await tx.shopCredential.updateMany({ where: { shopId: shop.id, status: 'ACTIVE' }, data: { status: 'NEEDS_REAUTH' } });
          return 'needs authorization';
        }
        let granted;
        try {
          granted = await renew(this.secrets.decrypt(credential.refreshTokenEnc, credential.keyVersion));
        } catch (error) {
          if (!(error instanceof PlatformRefused)) throw error;
          this.logger.error(`Refreshing the token of shop ${shop.code} was refused (${error.code})`);
          await tx.shopCredential.updateMany({ where: { shopId: shop.id, status: 'ACTIVE' }, data: { status: 'NEEDS_REAUTH' } });
          return 'needs authorization';
        }
        await tx.shopCredential.update({ where: { shopId: shop.id }, data: this.sealed(granted) });
        return { token: granted.accessToken };
      },
      { timeout: 30_000 },
    );
    if (outcome === 'needs authorization') throw new ShopNeedsAuthorization(shop);
    return outcome.token;
  }

  /** The platform has told us that the seller took the authorization back. */
  async revoked(shop: Shop): Promise<void> {
    await this.database.shopCredential.updateMany({ where: { shopId: shop.id, status: 'ACTIVE' }, data: { status: 'NEEDS_REAUTH' } });
  }

  private sealed({ accessToken, refreshToken, accessExpiresAt, refreshExpiresAt, authExpiresAt }: GrantedTokens) {
    return {
      accessTokenEnc: this.secrets.encrypt(accessToken),
      refreshTokenEnc: this.secrets.encrypt(refreshToken),
      accessExpiresAt,
      refreshExpiresAt,
      keyVersion: this.secrets.keyVersion,
      ...(authExpiresAt ? { authExpiresAt } : {}),
    };
  }
}
