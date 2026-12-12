import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { onTestFinished } from 'vitest';
import { startFakeLazada, type FakeLazada } from '../../fake-server/fake-lazada.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import type { ProviderGateway } from '../../src/provider/provider-gateway.js';
import { logIn } from './admin.js';
import { lazadaAppKey, lazadaAppSecret } from './app.js';
import { startFlow } from './flow.js';

/** Lazada's id of our shop LZ1 in the fake. */
export const LZ1 = '200001';

/** A fake Lazada with our shop, its listings created in Seller Center as one product each. */
export async function fakeLazada(db: PrismaClient): Promise<FakeLazada> {
  const fake = await startFakeLazada({ appKey: lazadaAppKey, appSecret: lazadaAppSecret, callbackUrl: '' });
  onTestFinished(() => fake.close());
  fake.addSeller(LZ1, 'Lazada MY shop');
  const listings = await db.listing.findMany({ where: { shop: { code: 'LZ1' } }, include: { variations: { orderBy: { sku: 'asc' } } }, orderBy: { code: 'asc' } });
  for (const listing of listings) fake.addProduct(LZ1, listing.variations.map((v) => v.sku));
  return fake;
}

/** The system, with Lazada through its real client against the fake, and Lazada's pushes reaching it. */
export async function startWithLazada(db: PrismaClient, provider: ProviderGateway, fake: FakeLazada) {
  const app = await startFlow(provider, { lazadaAt: fake.url });
  await app.app.listen(0, '127.0.0.1');
  const { port } = (app.app.getHttpServer() as unknown as Server).address() as AddressInfo;
  fake.options.callbackUrl = `http://127.0.0.1:${port}/webhooks/lazada`;
  fake.options.now = () => app.clock.now().getTime();
  const admin = await logIn(app.app);
  await app.polls(); // Shopee, in memory: so that it does not count as silent
  const shop = (code: string) => db.shop.findUniqueOrThrow({ where: { code } });
  return {
    ...app,
    admin,
    shop,
    /** As the admin does it: to Lazada, the seller logs in, and back. Returns where it ended. */
    async authorize(sellerId = LZ1): Promise<{ status: number; location?: string; text: string }> {
      // Logged in afresh: a test may have moved the clock past the 12 hours a session lasts.
      const { url } = (await (await logIn(app.app)).post(`shops/${(await shop('LZ1')).id}/authorize`).expect(200)).body as { url: string };
      const page = await (await fetch(url)).text();
      const link = new RegExp(`href="([^"]+)">[^<]*\\(${sellerId}\\)`).exec(page)![1]!.replaceAll('&amp;', '&');
      const back = new URL(link);
      // Coming from Lazada, the browser sends no cookie of ours.
      const answer = await request(app.app.getHttpServer()).get(back.pathname + back.search);
      return { status: answer.status, location: answer.headers.location, text: answer.text };
    },
  };
}

export type LazadaApp = Awaited<ReturnType<typeof startWithLazada>>;

/** Malaysia's date of a time, as Lazada's finance dates are. */
export const malaysianDay = (at: Date) => new Date(at.getTime() + 8 * 60 * 60_000).toISOString().slice(0, 10);
