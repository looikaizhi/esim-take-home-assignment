import type { ProviderProduct } from '../generated/prisma/client.js';
import { Decimal } from '../shared/money.js';
import type { Band, ChannelLimits, ListingRule } from './grouping-rules.js';

export type GroupedProduct = Pick<
  ProviderProduct,
  'productCode' | 'productType' | 'destination' | 'quotaGb' | 'usageDays'
>;

export interface PricedOption {
  dataOption: string;
  daysOption: number;
  priceMyr: Decimal;
}

const typeCode = { DAILY_PACK: 'DAY', DATA_PACK: 'DATA' } as const;

/** The rules whose ranges hold this product. Exactly one should. */
export function rulesFor(product: GroupedProduct, rules: readonly ListingRule[]): ListingRule[] {
  return rules.filter(
    (rule) =>
      rule.type === product.productType &&
      (!rule.destinations || rule.destinations.includes(product.destination)) &&
      within(product.quotaGb ?? Infinity, rule.dataGb) &&
      within(product.usageDays, rule.days),
  );
}

/** For example CN-DAY-1-3GB-04-10D. Made from the rule's ranges, so it never changes. */
export function listingCode(destination: string, rule: ListingRule): string {
  const data = bandCode(rule.dataGb, 'GB', String);
  const days = bandCode(rule.days, 'D', twoDigits);
  return [destination, typeCode[rule.type], data, days].filter(Boolean).join('-');
}

/** For example SP1-CN-DAY-3GB-07D. */
export function sku(shopCode: string, product: GroupedProduct): string {
  const data = product.quotaGb === null ? 'UNL' : `${product.quotaGb}GB`;
  const days = `${twoDigits(product.usageDays)}D`;
  return [shopCode, product.destination, typeCode[product.productType], data, days].join('-');
}

/** What the buyer picks on the Data tier: 1GB/Day, Unlimited, 5GB. */
export function dataOption(product: GroupedProduct): string {
  if (product.quotaGb === null) return 'Unlimited';
  return product.productType === 'DAILY_PACK' ? `${product.quotaGb}GB/Day` : `${product.quotaGb}GB`;
}

/** Everything about this listing that its channel would refuse. Empty when it is fine. */
export function checkListing(
  channel: string,
  limits: ChannelLimits,
  code: string,
  options: readonly PricedOption[],
): string[] {
  const problems: string[] = [];
  const listing = `${channel} listing ${code}`;

  if (limits.maxOptions !== null && options.length > limits.maxOptions) {
    problems.push(`${listing} has ${options.length} options; the limit is ${limits.maxOptions}`);
  }

  if (limits.maxPriceRatio !== null && options.length > 0) {
    const prices = options.map((option) => option.priceMyr);
    const lowest = Decimal.min(...prices);
    const highest = Decimal.max(...prices);
    if (highest.gt(lowest.times(limits.maxPriceRatio))) {
      problems.push(
        `${listing}: its highest price, RM ${highest.toFixed(2)}, ` +
          `is more than ${limits.maxPriceRatio} × its lowest, RM ${lowest.toFixed(2)}`,
      );
    }
  }

  const seen = new Set<string>();
  for (const { dataOption, daysOption } of options) {
    const name = `${dataOption} × ${daysOption} days`;
    if (seen.has(name)) problems.push(`${listing} has two products for ${name}`);
    seen.add(name);
  }

  return problems;
}

function within(value: number, [from, to]: Band): boolean {
  return value >= from && value <= to;
}

function bandCode([from, to]: Band, unit: string, format: (value: number) => string): string | null {
  if (from === 1 && to === Infinity) return null; // holds everything: nothing to say
  if (from === Infinity) return 'UNL';
  if (to === Infinity) return `${format(from)}${unit}-UP`;
  return from === to ? `${format(from)}${unit}` : `${format(from)}-${format(to)}${unit}`;
}

function twoDigits(value: number): string {
  return String(value).padStart(2, '0');
}
