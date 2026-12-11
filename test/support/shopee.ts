import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { onTestFinished } from 'vitest';
import { startFakeShopee, type FakeShopee } from '../../fake-server/fake-shopee.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import type { ProviderGateway } from '../../src/provider/provider-gateway.js';
import { logIn } from './admin.js';
import { shopeePartnerId, shopeePartnerKey, testConfig } from './app.js';
import { startFlow } from './flow.js';

/** Shopee's ids of our two shops in the fake. */
export const SP1 = 100001;
export const SP2 = 100002;

/** A fake Shopee with our two shops, each with its listings as a seller creates them in Seller Centre. */
export async function fakeShopee(db: PrismaClient): Promise<FakeShopee> {
  const fake = await startFakeShopee({ partnerId: shopeePartnerId, partnerKey: shopeePartnerKey, callbackUrl: '' });
  onTestFinished(() => fake.close());
  for (const [shopId, code] of [[SP1, 'SP1'], [SP2, 'SP2']] as const) {
    fake.addShop(shopId, `Shopee MY shop ${code.slice(2)}`);
    const listings = await db.listing.findMany({ where: { shop: { code } }, include: { variations: { orderBy: { sku: 'asc' } } }, orderBy: { code: 'asc' } });
    for (const listing of listings) fake.addListing(shopId, listing.code, listing.variations.map((v) => v.sku));
  }
  return fake;
}

/** The system, with Shopee through its real client against the fake, and Shopee's pushes reaching it. */
export async function startWithShopee(db: PrismaClient, provider: ProviderGateway, fake: FakeShopee) {
  const app = await startFlow(provider, { shopeeAt: fake.url });
  await app.app.listen(0, '127.0.0.1');
  const { port } = (app.app.getHttpServer() as unknown as Server).address() as AddressInfo;
  fake.options.callbackUrl = `http://127.0.0.1:${port}/webhooks/shopee`;
  // As behind a proxy: Shopee signs the address that it knows.
  fake.options.signedUrl = `${testConfig().publicUrl}/webhooks/shopee`;
  const admin = await logIn(app.app);
  await app.polls(); // Lazada, in memory: so that it does not count as silent
  const shop = (code: string) => db.shop.findUniqueOrThrow({ where: { code } });
  return {
    ...app,
    admin,
    shop,
    /** As the admin does it: to Shopee, the seller picks the shop, and back. Returns where it ended. */
    async authorize(code: string, shopeeShopId: number): Promise<{ status: number; location?: string; text: string }> {
      const { url } = (await admin.post(`shops/${(await shop(code)).id}/authorize`).expect(200)).body as { url: string };
      const page = await (await fetch(url)).text();
      const link = [...page.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!.replaceAll('&amp;', '&')).find((href) => href.includes(`shop_id=${shopeeShopId}`))!;
      const back = new URL(link);
      // Coming from Shopee, the browser sends no cookie of ours.
      const answer = await request(app.app.getHttpServer()).get(back.pathname + back.search);
      return { status: answer.status, location: answer.headers.location, text: answer.text };
    },
  };
}

export type ShopeeApp = Awaited<ReturnType<typeof startWithShopee>>;

/** A Shopee timestamp: seconds. */
export const seconds = (date: Date) => Math.floor(date.getTime() / 1000);
