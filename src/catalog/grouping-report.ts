import type { Channel, PrismaClient, ProviderProduct } from '../generated/prisma/client.js';
import { targetPriceMyr, type Pricing } from '../pricing/target-price.js';
import { Decimal } from '../shared/money.js';
import { checkListing } from './grouping.js';
import { groupingRules } from './grouping-rules.js';
import { channelNames, listingDescription } from './listing-text.js';
import { readShopListings, type ShopListing } from './shop-listings.js';

interface PricedListing {
  code: string;
  title: string;
  validityDays: number;
  options: { productCode: string; dataOption: string; daysOption: number; priceMyr: Decimal }[];
  lowest: Decimal;
  highest: Decimal;
}

interface ChannelReport {
  channel: Channel;
  shopCodes: string[];
  listings: PricedListing[];
}

const channels: Channel[] = ['SHOPEE', 'LAZADA', 'WEBSITE'];

/** docs/listing-grouping.md: every channel's listings as the first shop of that channel has them. */
export async function renderGroupingReport(db: PrismaClient, pricing: Pricing): Promise<string> {
  const products = await db.providerProduct.findMany({ where: { active: true } });
  const shops = await db.shop.findMany({ orderBy: { code: 'asc' } });
  const reports: ChannelReport[] = [];
  for (const channel of channels) {
    const shopCodes = shops.filter((shop) => shop.channel === channel).map((shop) => shop.code);
    const shop = shops.find((s) => s.code === shopCodes[0]);
    if (!shop) continue;
    const listings = (await readShopListings(db, shop.id)).map((listing) => priced(listing, pricing));
    reports.push({ channel, shopCodes, listings });
  }

  return [
    intro(pricing),
    pricesSection(products, pricing),
    summarySection(reports, products.length),
    descriptionSection(reports),
    ...reports.map(channelSection),
  ].join('\n\n') + '\n';
}

function intro(pricing: Pricing): string {
  return `# Listing grouping

Written by \`npm run seed\` from \`data/provider-products.json\` and the rules in
\`src/catalog/grouping-rules.ts\`. Do not edit it by hand. The README explains the rules.

Prices are default prices: the provider's cost in USD × ${pricing.markup.toString()} × ${pricing.usdToMyr.toFixed(2)} MYR/USD,
rounded half up to RM 0.01. The limits are checked on these prices, and the Limits column says
whether a listing passes; ratios are shown rounded to 0.01.`;
}

/** How price moves with data and days: what the bands are built on. */
function pricesSection(products: ProviderProduct[], pricing: Pricing): string {
  const key = (destination: string, type: string, quotaGb: number | null, days: number) =>
    `${destination}|${type}|${quotaGb}|${days}`;
  const prices = new Map(
    products.map((p) => [
      key(p.destination, p.productType, p.quotaGb, p.usageDays),
      targetPriceMyr(p.netPriceUsd, null, pricing),
    ]),
  );
  const daily = products.filter((p) => p.productType === 'DAILY_PACK');
  const data = products.filter((p) => p.productType === 'DATA_PACK');

  const comparisons: [string, [ProviderProduct, string][]][] = [
    [
      'Day pass 1/2/3GB a day: 30 days ÷ 1 day, same data',
      daily
        .filter((p) => p.quotaGb !== null && p.quotaGb <= 3 && p.usageDays === 30)
        .map((p) => [p, key(p.destination, p.productType, p.quotaGb, 1)]),
    ],
    [
      'Day pass: 3GB a day ÷ 1GB a day, same days',
      daily.filter((p) => p.quotaGb === 3).map((p) => [p, key(p.destination, p.productType, 1, p.usageDays)]),
    ],
    [
      'Day pass: Unlimited or 100GB a day ÷ 1GB a day, same days',
      daily
        .filter((p) => p.quotaGb === null || p.quotaGb === 100)
        .map((p) => [p, key(p.destination, p.productType, 1, p.usageDays)]),
    ],
    [
      'Data plan: 50GB ÷ 1GB, same days',
      data.filter((p) => p.quotaGb === 50).map((p) => [p, key(p.destination, p.productType, 1, p.usageDays)]),
    ],
    [
      'Data plan: 30 days ÷ 3 days, same data',
      data.filter((p) => p.usageDays === 30).map((p) => [p, key(p.destination, p.productType, p.quotaGb, 3)]),
    ],
  ];

  const rows = comparisons.map(([name, pairs]) => {
    const ratios = pairs.flatMap(([product, otherKey]) => {
      const other = prices.get(otherKey);
      return other ? [targetPriceMyr(product.netPriceUsd, null, pricing).div(other)] : [];
    });
    return `| ${name} | ${ratios.length} | ${ratio(Decimal.min(...ratios))} – ${ratio(Decimal.max(...ratios))} |`;
  });

  return `## How price moves with data and days

Each row compares pairs of products that differ in one thing only, across every destination.

| Comparison | Pairs | Price ratio |
|---|---|---|
${rows.join('\n')}`;
}

function summarySection(reports: ChannelReport[], productCount: number): string {
  const row = (name: string, cell: (report: ChannelReport) => string) =>
    `| ${name} | ${reports.map(cell).join(' | ')} |`;
  const limit = (value: number | string | null, unit = '') => (value === null ? 'no limit' : `limit ${value}${unit}`);

  return `## Summary

| | ${reports.map((r) => channelNames[r.channel]).join(' | ')} |
|---|${reports.map(() => '---|').join('')}
${[
  row('Shops', (r) => r.shopCodes.join(', ')),
  row('Listings', (r) => String(r.listings.length)),
  row('Products listed', (r) => {
    const listed = new Set(r.listings.flatMap((l) => l.options.map((o) => o.productCode)));
    return `${listed.size} of ${productCount}`;
  }),
  row('Largest listing', (r) => {
    const largest = Math.max(...r.listings.map((l) => l.options.length));
    return `${largest} options (${limit(groupingRules[r.channel].maxOptions)})`;
  }),
  row('Widest price range', (r) => {
    const widest = Decimal.max(...r.listings.map((l) => l.highest.div(l.lowest)));
    return `${ratio(widest)} (${limit(groupingRules[r.channel].maxPriceRatio, '×')})`;
  }),
  row('Listings breaking a limit', (r) => String(r.listings.filter((l) => problems(r.channel, l).length > 0).length)),
].join('\n')}

Every listing has two tiers, Data then Days, even where Data has one option, so that adding an option
never changes the tier structure of a published listing.`;
}

function descriptionSection(reports: ChannelReport[]): string {
  const descriptions = new Set(reports.flatMap((r) => r.listings.map((l) => listingDescription(l.validityDays))));
  return `## Description

Every listing's description says:

${[...descriptions].map((text) => `> ${text}`).join('\n>\n')}`;
}

function channelSection(report: ChannelReport): string {
  const name = channelNames[report.channel];
  const rules = groupingRules[report.channel];
  const [shown, ...others] = report.shopCodes;
  const otherShops =
    others.length > 0 ? ` ${others.join(', ')} has the same listings, with SKUs of its own.` : '';
  const limits = [
    rules.maxOptions === null ? 'no limit on options' : `at most ${rules.maxOptions} options a listing`,
    rules.maxPriceRatio === null
      ? 'no limit on price range'
      : `highest price at most ${rules.maxPriceRatio} × the lowest`,
  ].join('; ');

  const rows = report.listings.map((l, index) => {
    const dataOptions = [...new Set(l.options.map((o) => o.dataOption))].join(' / ');
    const days = compressDays(l.options.map((o) => o.daysOption));
    const check = problems(report.channel, l).length === 0 ? 'pass' : 'FAIL';
    return (
      `| ${index + 1} | \`${l.code}\` | ${l.title} | ${dataOptions} | ${days} | ${l.options.length} | ` +
      `${l.lowest.toFixed(2)} – ${l.highest.toFixed(2)} | ${ratio(l.highest.div(l.lowest))} | ${check} |`
    );
  });

  return `## ${name}

Shop ${shown} is shown.${otherShops} Limits: ${limits}.

| # | Code | Title | Data | Days | Options | Price (RM) | Range | Limits |
|---|---|---|---|---|---|---|---|---|
${rows.join('\n')}

### ${name}: prices (RM)

${report.listings.map(priceGrid).join('\n\n')}`;
}

function priceGrid(listing: PricedListing): string {
  const dataOptions = [...new Set(listing.options.map((o) => o.dataOption))];
  const days = [...new Set(listing.options.map((o) => o.daysOption))].sort((a, b) => a - b);
  const price = new Map(listing.options.map((o) => [`${o.dataOption}|${o.daysOption}`, o.priceMyr.toFixed(2)]));
  const rows = dataOptions.map(
    (data) => `| ${data} | ${days.map((d) => price.get(`${data}|${d}`) ?? '–').join(' | ')} |`,
  );
  return `**${listing.title}** (\`${listing.code}\`)

| Data \\ Days | ${days.join(' | ')} |
|---|${days.map(() => '---|').join('')}
${rows.join('\n')}`;
}

function priced(listing: ShopListing, pricing: Pricing): PricedListing {
  const options = listing.variations.map((v) => ({
    productCode: v.productCode,
    dataOption: v.dataOption,
    daysOption: v.daysOption,
    priceMyr: targetPriceMyr(v.product.netPriceUsd, v.priceOverrideMyr, pricing),
  }));
  const prices = options.map((o) => o.priceMyr);
  return {
    code: listing.code,
    title: listing.title,
    validityDays: Math.min(...listing.variations.map((v) => v.product.validityDays)),
    options,
    lowest: Decimal.min(...prices),
    highest: Decimal.max(...prices),
  };
}

function problems(channel: Channel, listing: PricedListing): string[] {
  return checkListing(channelNames[channel], groupingRules[channel], listing.code, listing.options);
}

function ratio(value: Decimal): string {
  return `${value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)}×`;
}

/** 1, 2, 3, 4, 10, 12 → "1–4, 10, 12" */
function compressDays(values: number[]): string {
  const days = [...new Set(values)].sort((a, b) => a - b);
  const runs: number[][] = [];
  for (const day of days) {
    const run = runs.at(-1);
    if (run && run.at(-1) === day - 1) run.push(day);
    else runs.push([day]);
  }
  return runs
    .flatMap((run) => (run.length >= 3 ? [`${run[0]}–${run.at(-1)}`] : run.map(String)))
    .join(', ');
}
