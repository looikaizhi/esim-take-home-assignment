import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { NestFactory } from '@nestjs/core';
import { isoTime, startFakeLazada, type FakeLazada } from '../fake-server/fake-lazada.js';
import { startFakeProvider, type FakeProvider } from '../fake-server/fake-provider.js';
import { startFakeShopee, type FakeShopee } from '../fake-server/fake-shopee.js';
import { emptyDatabase, migrateDatabase } from '../prisma/scratch-database.js';
import { seedCatalogue } from '../prisma/seed-catalogue.js';
import { AppModule } from '../src/app.module.js';
import { channelNames, destinationName, planName } from '../src/catalog/listing-text.js';
import { sku } from '../src/catalog/grouping.js';
import { LazadaTokens } from '../src/channels/lazada/lazada-tokens.js';
import { ShopeeTokens } from '../src/channels/shopee/shopee-tokens.js';
import { MarketplaceEventsJob } from '../src/channels/marketplace-orders.js';
import type { ChannelSettlement } from '../src/finance/channel-settlement.js';
import { Profits } from '../src/finance/profits.js';
import { Reports, type ReportFigures } from '../src/finance/reports.js';
import { SettlementJob } from '../src/finance/settlement-job.js';
import { DeliveryJob } from '../src/fulfilment/delivery-job.js';
import { ProviderEventsJob } from '../src/fulfilment/provider-events-job.js';
import { PurchaseJob } from '../src/fulfilment/purchase-job.js';
import type { Channel } from '../src/generated/prisma/client.js';
import { targetPriceMyr } from '../src/pricing/target-price.js';
import { ChannelRefunds } from '../src/refunds/channel-refunds.js';
import { ProviderRefunds } from '../src/refunds/provider-refunds.js';
import { Refunds } from '../src/refunds/refunds.js';
import { StoppedCardsJob } from '../src/refunds/stopped-cards-job.js';
import type { Config } from '../src/shared/config.js';
import { Database } from '../src/shared/database.js';
import { AppLogger } from '../src/shared/logger.js';
import { Decimal, roundMoney } from '../src/shared/money.js';

/** The same four sales on every channel. One card of every sale but the first is refunded. */
const SALES: { name: string; productCode: string; quantity: number; refund?: { used: boolean; providerUsd?: string; buyerShare?: string }; story: string }[] = [
  { name: 'A sold', productCode: 'A-0047-ES-AU-K7-MQ-D-7D/60D-1GB', quantity: 2, story: 'sold, and not refunded' },
  {
    name: 'B refunded unused',
    productCode: 'A-0047-ES-AU-K7-MQ-D-15D/60D-1GB',
    quantity: 1,
    refund: { used: false },
    story: 'refunded before use; the provider returns its whole cost',
  },
  {
    name: 'C refunded used',
    productCode: 'A-0093-ES-AU-T-K7-5D/60D-10GB',
    quantity: 1,
    refund: { used: true, providerUsd: '2.00', buyerShare: '0.5' },
    story: 'refunded after use; the buyer gets half back, and the provider USD 2.00',
  },
  {
    name: 'D 1 of 3 refunded',
    productCode: 'A-0058-ES-AU-ab2-D-5D/60D-1GB',
    quantity: 3,
    refund: { used: false },
    story: '1 of 3 refunded before use; the provider returns its whole cost',
  },
];
const CHANNELS: { channel: Channel; shop: string }[] = [
  { channel: 'SHOPEE', shop: 'SP1' },
  { channel: 'LAZADA', shop: 'LZ1' },
  { channel: 'WEBSITE', shop: 'WEB' },
];

/**
 * Orders from every channel, bought, delivered, refunded in three ways, down to their profit and
 * the report. Everything is the real system but the provider, Shopee and Lazada, which are the
 * fake ones. Empties the database first, so it can be run again.
 */
export async function runDemo(config: Config, print: (line: string) => void): Promise<void> {
  migrateDatabase(config.databaseUrl);
  const provider = await startFakeProvider({ ...config.provider, callbackUrl: '' });
  const shopee = await startFakeShopee({ ...config.shopee, callbackUrl: '' });
  const lazada = await startFakeLazada({ ...config.lazada, callbackUrl: '' });
  try {
    const shopeeAt = { ...config.shopee, baseUrl: shopee.url, authUrl: `${shopee.url}/auth` };
    const lazadaAt = { ...config.lazada, baseUrl: `${lazada.url}/rest`, authUrl: lazada.url };
    await runWith({ ...config, provider: { ...config.provider, baseUrl: provider.url }, shopee: shopeeAt, lazada: lazadaAt }, { provider, shopee, lazada }, print);
  } finally {
    await lazada.close();
    await shopee.close();
    await provider.close();
  }
}

/** Shopee's id of our shop SP1 in the fake Shopee. */
const SHOPEE_SHOP = 100001;
/** Lazada's id of our shop LZ1 in the fake Lazada. */
const LAZADA_SELLER = '200001';

async function runWith(
  config: Config,
  { provider, shopee, lazada }: { provider: FakeProvider; shopee: FakeShopee; lazada: FakeLazada },
  print: (line: string) => void,
): Promise<void> {
  const app = await NestFactory.create(AppModule.with(config), {
    logger: new AppLogger({ logLevels: ['error', 'warn'] }),
    rawBody: true,
    abortOnError: false,
  });
  const database = app.get(Database);
  try {
    await emptyDatabase(database);
    await seedCatalogue(database, JSON.parse(readFileSync('data/provider-products.json', 'utf8')), config.pricing);
    await app.listen(0, '127.0.0.1');
    const { port } = (app.getHttpServer() as Server).address() as AddressInfo;
    const address = `http://127.0.0.1:${port}`;
    provider.options.callbackUrl = `${address}/webhooks/provider`;
    shopee.options.callbackUrl = `${address}/webhooks/shopee`;
    shopee.options.signedUrl = `${config.publicUrl}/webhooks/shopee`;
    lazada.options.callbackUrl = `${address}/webhooks/lazada`;

    const products = new Map((await database.providerProduct.findMany()).map((p) => [p.productCode, p]));
    const shops = new Map((await database.shop.findMany()).map((s) => [s.code, s]));
    // Shopee and Lazada through their real clients, against the fake ones: the sellers have listed
    // our listings in their seller centers, and authorize us.
    shopee.addShop(SHOPEE_SHOP, 'Shopee MY shop 1');
    for (const listing of await database.listing.findMany({ where: { shop: { code: 'SP1' } }, include: { variations: true } })) {
      shopee.addListing(SHOPEE_SHOP, listing.code, listing.variations.map((v) => v.sku));
    }
    await app.get(ShopeeTokens).authorize(shops.get('SP1')!, shopee.authorize(SHOPEE_SHOP), SHOPEE_SHOP);
    lazada.addSeller(LAZADA_SELLER, 'Lazada MY shop');
    for (const listing of await database.listing.findMany({ where: { shop: { code: 'LZ1' } }, include: { variations: true } })) {
      lazada.addProduct(LAZADA_SELLER, listing.variations.map((v) => v.sku));
    }
    await app.get(LazadaTokens).authorize(shops.get('LZ1')!, lazada.authorize(LAZADA_SELLER));
    const now = new Date();
    const orders = CHANNELS.flatMap(({ channel, shop }) =>
      SALES.map((sale) => {
        const product = products.get(sale.productCode)!;
        const price = targetPriceMyr(product.netPriceUsd, null, config.pricing);
        const paid = price.times(sale.quantity);
        const back = sale.refund?.buyerShare ? roundMoney(price.times(sale.refund.buyerShare)) : price;
        return { ...sale, channel, shop: shops.get(shop)!, externalOrderId: `DEMO-${shop}-${sale.name[0]}`, sku: sku(shop, product), product, price, paid, back };
      }),
    );
    type DemoOrder = (typeof orders)[number];

    const post = async (path: string, body: object) => {
      const response = await fetch(address + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': config.websiteApiKey },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`POST ${path} answered ${response.status}`);
      return response.json() as Promise<{ id: string; orderPage: string }>;
    };
    const saved = (order: DemoOrder) =>
      database.order.findUniqueOrThrow({
        where: { shopId_externalOrderId: { shopId: order.shop.id, externalOrderId: order.externalOrderId } },
        include: { items: { include: { units: { include: { attempts: true }, orderBy: { seq: 'asc' } } } }, refundCases: { include: { items: true } } },
      });
    const firstCard = async (order: DemoOrder) => (await saved(order)).items[0]!.units[0]!;
    const shopeeSeconds = Math.floor(now.getTime() / 1000);
    /** The platform pushes that this order changed, and we read it afresh. */
    const changes = async (order: DemoOrder, refunded: boolean) => {
      if (order.channel === 'SHOPEE') return shopeeChanges(order, refunded);
      return lazadaChanges(order, refunded);
    };
    /** On Shopee: the buyer orders, or Shopee accepts the return of one eSIM, and Shopee pushes that. */
    const shopeeChanges = async (order: DemoOrder, refunded: boolean) => {
      const sn = order.externalOrderId;
      if (!refunded) {
        shopee.placeOrder(SHOPEE_SHOP, {
          order_sn: sn,
          time: shopeeSeconds,
          lines: [{ sku: order.sku, quantity: order.quantity, price: Number(order.price.toFixed(2)) }],
          total: Number(order.paid.toFixed(2)),
        });
      } else {
        const [line] = shopee.shops.get(SHOPEE_SHOP)!.orders.get(sn)!.item_list;
        shopee.putReturn(SHOPEE_SHOP, {
          return_sn: `${sn}-R1`,
          order_sn: sn,
          status: 'ACCEPTED',
          refund_amount: Number(order.back.toFixed(2)),
          create_time: shopeeSeconds,
          time: shopeeSeconds + 1,
          item: [{ item_id: line!.item_id, model_id: line!.model_id, amount: 1, item_price: Number(order.price.toFixed(2)) }],
        });
        shopee.updateOrder(SHOPEE_SHOP, sn, shopeeSeconds + 1, { order_status: 'TO_RETURN' });
      }
      await shopee.push(SHOPEE_SHOP, sn);
      await app.get(MarketplaceEventsJob).runOnce();
    };
    /** On Lazada: the buyer orders, one order item for each eSIM, or Lazada refunds one of them, and Lazada pushes that. */
    const lazadaChanges = async (order: DemoOrder, refunded: boolean) => {
      const id = order.externalOrderId;
      if (!refunded) {
        // Sent twice, the order stays the one it was: its items keep their ids.
        if (!lazada.sellers.get(LAZADA_SELLER)!.orders.has(id)) lazada.placeOrder(LAZADA_SELLER, { order_id: id, time: now.getTime(), lines: [{ sku: order.sku, quantity: order.quantity, price: Number(order.price.toFixed(2)) }] });
      } else {
        const [item] = lazada.sellers.get(LAZADA_SELLER)!.orders.get(id)!.items;
        lazada.putReverse(LAZADA_SELLER, {
          reverse_order_id: `${id}-R1`,
          trade_order_id: id,
          request_type: 'ONLY_REFUND',
          time: now.getTime() + 1_000,
          lines: [{ reverse_order_line_id: `${id}-R1-1`, trade_order_line_id: item!.order_item_id, reverse_status: 'REFUND_SUCCESS', refund_amount: Number(order.back.times(100).toFixed(0)) }],
        });
        lazada.updateItems(LAZADA_SELLER, id, now.getTime() + 1_000, 'returned', [item!.order_item_id]);
      }
      await lazada.push(LAZADA_SELLER, id, refunded ? 10 : 0);
      await app.get(MarketplaceEventsJob).runOnce();
    };
    const place = async (order: DemoOrder) => {
      if (order.channel !== 'WEBSITE') return changes(order, false);
      await post('/website/orders', {
        orderId: order.externalOrderId,
        placedAt: now.toISOString(),
        paidAt: now.toISOString(),
        totalPaidMyr: order.paid.toFixed(2),
        items: [{ itemId: '1', sku: order.sku, quantity: order.quantity, unitPriceMyr: order.price.toFixed(2) }],
      });
    };

    print('eSIM demo');
    print('');
    print('The same four sales on Shopee, Lazada and the website:');
    for (const { name, quantity, product, price, story } of orders.slice(0, SALES.length)) {
      print(`   ${name[0]}  ${quantity} x ${planName(product)}, RM ${price.toFixed(2)} each: ${story}.`);
    }
    print('');
    for (const order of orders) {
      await place(order);
      await place(order); // sent twice, as channels do
    }
    const ordered = orders.reduce((sum, order) => sum + order.quantity, 0);
    print(`1. Orders     ${await database.order.count()} paid orders for ${ordered} eSIMs, each sent to us twice.`);

    await app.get(PurchaseJob).runOnce();
    await provider.settled();
    await app.get(ProviderEventsJob).runOnce();
    if (provider.sales.size !== ordered) throw new Error(`${provider.sales.size} eSIMs were bought for ${ordered} ordered`);
    print(`2. Buying     ${provider.sales.size} eSIMs bought from the provider: one for each ordered, none twice.`);

    await app.get(DeliveryJob).runOnce();
    const delivered = await database.esimUnit.count({ where: { status: 'DELIVERED' } });
    const sent = await database.esimUnit.count({ where: { status: 'DELIVERED', orderItem: { order: { shop: { channel: { not: 'WEBSITE' } } } } } });
    print(`3. Delivery   ${delivered} delivered: ${sent} through the Shopee and Lazada chats, ${delivered - sent} on the website's order pages.`);

    const refunds = orders.filter((order) => order.refund);
    for (const order of refunds.filter((o) => o.refund!.used)) {
      await provider.setOrderStatus((await firstCard(order)).iccid!, 'INUSE');
    }
    await app.get(ProviderEventsJob).runOnce();
    for (const order of refunds) {
      const card = await firstCard(order);
      if (order.channel === 'WEBSITE') {
        const { pageToken } = await saved(order);
        const { id } = await post(`/orders/${pageToken}/refunds`, { requestId: 'R1', cards: [card.id] });
        // As an admin does: having looked at whether the eSIM was used.
        const seen = Object.fromEntries((await app.get(Refunds).review(id)).map((reviewed) => [reviewed.cardId, reviewed.usage]));
        await app.get(Refunds).approve(id, { seen, amounts: order.refund!.used ? { [card.id]: order.back.toFixed(2) } : {} });
      } else {
        await changes(order, true);
        // Three alike, and the platform does not say which one: an admin does.
        if (order.quantity > 1) await app.get(ChannelRefunds).confirm((await saved(order)).refundCases[0]!.id, [card.id]);
      }
    }
    await app.get(StoppedCardsJob).runOnce();
    for (const order of refunds) {
      const usd = order.refund!.providerUsd ?? order.product.netPriceUsd.toFixed(2);
      await app.get(ProviderRefunds).record((await saved(order)).refundCases[0]!.items[0]!.id, usd);
    }
    const stopped = await database.esimUnit.count({ where: { status: 'REFUNDED' } });
    const ended = await database.esimUnit.count({ where: { terminatedAt: { not: null } } });
    print(`4. Refunds    ${stopped} cards refunded and stopped; ${ended} of them were in use, and were ended at the provider.`);

    for (const order of refunds.filter((o) => o.channel !== 'WEBSITE')) {
      const money = settlement(order, config.feeRates[order.channel], now);
      if (order.channel === 'LAZADA') {
        // Lazada pays out its transactions once the items are delivered, or returned.
        const { items } = lazada.sellers.get(LAZADA_SELLER)!.orders.get(order.externalOrderId)!;
        lazada.updateItems(LAZADA_SELLER, order.externalOrderId, now.getTime() + 2_000, 'delivered', items.filter((i) => i.status !== 'returned').map((i) => i.order_item_id));
        for (const entry of money.entries) {
          lazada.putTransaction(LAZADA_SELLER, order.externalOrderId, {
            transaction_number: `${order.externalOrderId}-${entry.id}`,
            amount: entry.amountMyr.toFixed(2),
            fee_name: entry.label,
            transaction_type: entry.label,
            paid_status: 'Paid',
            transaction_date: isoTime(now.getTime()).slice(0, 10),
          });
        }
        continue;
      }
      // Shopee releases the escrow once the order is completed.
      shopee.setEscrow(SHOPEE_SHOP, order.externalOrderId, Number(money.entries[0]!.amountMyr.toFixed(2)));
      shopee.updateOrder(SHOPEE_SHOP, order.externalOrderId, shopeeSeconds + 2, { order_status: 'COMPLETED' });
    }
    await app.get(SettlementJob).runOnce();
    print('5. Money      Shopee and Lazada have settled their refunded orders, and not yet the others.');

    const lines: string[][] = [];
    for (const order of orders) {
      const profit = (await app.get(Profits).of((await saved(order)).id))!;
      const sum = (amounts: { amountMyr: string | null }[]) => amounts.reduce((total, a) => total.plus(a.amountMyr ?? 0), new Decimal(0)).toFixed(2);
      const of = (source: string) => profit.entries.filter((entry) => entry.source === source && entry.counted);
      lines.push([
        channelNames[order.channel],
        order.name,
        order.paid.toFixed(2),
        sum([...of('CHANNEL'), ...profit.estimates]),
        sum(of('PROVIDER_COST')),
        sum(of('PROVIDER_CREDIT')),
        profit.profitMyr,
        profit.estimated ? 'estimated' : '',
      ]);
    }
    print('');
    print('Profit per order, in MYR. Income is after fees and Buyer Refunds.');
    print('');
    table(['Channel', 'Sale', 'Buyer paid', 'Income', 'eSIM cost', 'Provider Refund', 'Profit', ''], lines, 2).forEach((line) => print(line));

    const today = new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const report = await app.get(Reports).build(today, today);
    const shown = (f: ReportFigures) => [`${f.cards}`, `${f.refundedCards}`, `${f.refundRatePercent}%`, f.profitMyr, f.estimated ? 'estimated' : ''];
    const typeNames = { DAILY_PACK: 'Day pass', DATA_PACK: 'Data plan' };
    print('');
    print('Report: profit and refund rate by channel, destination and type.');
    print('');
    table(
      ['Channel', 'Destination', 'Type', 'Cards', 'Refunded', 'Refund rate', 'Profit', ''],
      [
        ...report.rows.map((row) => [channelNames[row.channel], destinationName(row.destination!), typeNames[row.type!], ...shown(row)]),
        ['Total', '', '', ...shown(report.total)],
      ],
      3,
    ).forEach((line) => print(line));
  } finally {
    await app.close();
  }
}

/** The order's money as the platform would report it. It gives back its fee on what it refunds. */
function settlement(order: { channel: Channel; paid: Decimal; back: Decimal }, feeRate: Decimal, at: Date): ChannelSettlement {
  const entry = (id: string, label: string, amountMyr: Decimal) => ({ id, label, amountMyr, at });
  const fee = roundMoney(order.paid.times(feeRate));
  const returned = roundMoney(order.back.times(feeRate));
  return {
    complete: true,
    entries:
      order.channel === 'SHOPEE'
        ? [entry('escrow', 'Escrow', order.paid.minus(fee).minus(order.back).plus(returned))]
        : [
            entry('1', 'Item price', order.paid),
            entry('2', 'Fees', fee.neg()),
            entry('3', 'Item price returned', order.back.neg()),
            entry('4', 'Fees returned', returned),
          ],
  };
}

/** Lines of text: these first columns are words, to the left; the others are numbers, to the right. */
function table(head: string[], rows: string[][], words: number): string[] {
  const widths = head.map((title, i) => Math.max(title.length, ...rows.map((row) => row[i]!.length)));
  const line = (cells: string[]) =>
    cells.map((cell, i) => (i < words || i === cells.length - 1 ? cell.padEnd(widths[i]!) : cell.padStart(widths[i]!))).join('  ').trimEnd();
  return [line(head), widths.map((width) => '-'.repeat(width)).join('  ').trimEnd(), ...rows.map(line)];
}
