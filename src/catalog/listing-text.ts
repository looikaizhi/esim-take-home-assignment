import type { Channel } from '../generated/prisma/enums.js';
import { dataOption, type GroupedProduct } from './grouping.js';

/** In the order listings are shown. */
const destinations: Record<string, string> = {
  CN: 'China',
  TH: 'Thailand',
  SG: 'Singapore',
  VN: 'Vietnam',
  'HK-MO': 'Hong Kong & Macau',
};

export const channelNames: Record<Channel, string> = {
  SHOPEE: 'Shopee',
  LAZADA: 'Lazada',
  WEBSITE: 'Website',
};

export function destinationName(destination: string): string {
  const name = destinations[destination];
  if (!name) throw new Error(`Destination ${destination} has no name: add it to listing-text.ts`);
  return name;
}

/** For sorting: destinations in the order above. */
export function destinationRank(destination: string): number {
  return Object.keys(destinations).indexOf(destination);
}

/** For example "China eSIM Daily 1/2/3GB · 4–10 Days", from the options the listing starts with. */
export function listingTitle(products: readonly GroupedProduct[]): string {
  const [first] = products;
  if (!first) throw new Error('A listing needs at least one product');
  const place = destinationName(first.destination);
  const quotas = distinct(products.map((product) => product.quotaGb ?? Infinity));
  const days = distinct(products.map((product) => product.usageDays));
  const daysText = `${span(days)} ${days.length === 1 && days[0] === 1 ? 'Day' : 'Days'}`;

  if (first.productType === 'DATA_PACK') return `${place} eSIM Data Plan ${span(quotas)}GB · ${daysText}`;
  const capped = quotas.filter(Number.isFinite);
  const cappedText = capped.length > 0 ? `${capped.join('/')}GB` : '';
  const dataText = quotas.includes(Infinity) ? [cappedText, 'Unlimited'].filter(Boolean).join(' & ') : cappedText;
  return `${place} eSIM Daily ${dataText} · ${daysText}`;
}

/** One option, for example "China 1GB/Day · 3 Days". */
export function planName(product: GroupedProduct): string {
  const days = `${product.usageDays} ${product.usageDays === 1 ? 'Day' : 'Days'}`;
  return `${destinationName(product.destination)} ${dataOption(product)} · ${days}`;
}

export function listingDescription(validityDays: number): string {
  return (
    `Activate this eSIM within ${validityDays} days of purchase. ` +
    'The days of your plan count from the first time it connects to a network.'
  );
}

function distinct(values: number[]): number[] {
  return [...new Set(values)].sort((a, b) => a - b);
}

function span(values: number[]): string {
  const first = values[0];
  const last = values.at(-1);
  return first === last ? `${first}` : `${first}–${last}`;
}
