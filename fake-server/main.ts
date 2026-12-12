import { Database } from '../src/shared/database.js';
import { loadConfigOrExit } from '../src/shared/environment.js';
import { startFakeLazada } from './fake-lazada.js';
import { startFakeProvider } from './fake-provider.js';
import { startFakeShopee } from './fake-shopee.js';

/**
 * Runs the fake provider at PROVIDER_BASE_URL, the fake Shopee at SHOPEE_BASE_URL and the fake Lazada
 * at LAZADA_BASE_URL, sending their webhooks and pushes to the system on PORT.
 */
const config = loadConfigOrExit();
const portOf = (url: string, example: string) => {
  const port = Number(new URL(url).port);
  if (!port) {
    console.error(`${url} must name a port for the fake server, such as ${example}`);
    process.exit(1);
  }
  return port;
};

const provider = await startFakeProvider({
  accountId: config.provider.accountId,
  secret: config.provider.secret,
  callbackUrl: `http://127.0.0.1:${config.port}/webhooks/provider`,
  port: portOf(config.provider.baseUrl, 'http://127.0.0.1:3200/openapi'),
  notifyAfterMs: 1_000,
});
console.log(`Fake provider at ${provider.url}, sending webhooks to ${provider.options.callbackUrl}`);

const shopee = await startFakeShopee({
  partnerId: config.shopee.partnerId,
  partnerKey: config.shopee.partnerKey,
  callbackUrl: `http://127.0.0.1:${config.port}/webhooks/shopee`,
  signedUrl: `${config.publicUrl}/webhooks/shopee`,
  port: portOf(config.shopee.baseUrl, 'http://127.0.0.1:3300'),
});
// Its two shops have listed our listings in Seller Centre, as docs/listing-grouping.md has them.
const database = new Database(config);
for (const [shopId, code] of [[100001, 'SP1'], [100002, 'SP2']] as const) {
  shopee.addShop(shopId, `Shopee MY shop ${code.slice(2)}`);
  // In the same order every time, so that their ids are the same after a restart.
  const listings = await database.listing.findMany({ where: { shop: { code } }, include: { variations: { orderBy: { sku: 'asc' } } }, orderBy: { code: 'asc' } });
  for (const listing of listings) shopee.addListing(shopId, listing.code, listing.variations.map((v) => v.sku));
}
console.log(`Fake Shopee at ${shopee.url}, sending pushes to ${shopee.options.callbackUrl}`);

const lazada = await startFakeLazada({
  appKey: config.lazada.appKey,
  appSecret: config.lazada.appSecret,
  callbackUrl: `http://127.0.0.1:${config.port}/webhooks/lazada`,
  port: portOf(config.lazada.baseUrl, 'http://127.0.0.1:3400/rest'),
});
// Its seller has created our listings in Seller Center, one product each.
lazada.addSeller('200001', 'Lazada MY shop');
for (const listing of await database.listing.findMany({ where: { shop: { code: 'LZ1' } }, include: { variations: { orderBy: { sku: 'asc' } } }, orderBy: { code: 'asc' } })) {
  lazada.addProduct('200001', listing.variations.map((v) => v.sku));
}
await database.$disconnect();
console.log(`Fake Lazada at ${lazada.url}, sending pushes to ${lazada.options.callbackUrl}`);
