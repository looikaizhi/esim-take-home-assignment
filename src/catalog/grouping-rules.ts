import type { Channel, ProductType } from '../generated/prisma/enums.js';

/**
 * How each channel groups the provider's products into listings.
 *
 * Every listing rule is a pair of closed ranges, one on data and one on days, and makes one listing
 * per destination that has products inside both. A listing's code is made from its ranges, so a
 * range that has been published must never change. A product inside a range joins that listing as
 * one more option; a product outside every range needs a new rule, which becomes a new listing.
 */

/** Both ends included. Unlimited data counts as Infinity. */
export type Band = readonly [from: number, to: number];

export interface ListingRule {
  type: ProductType;
  dataGb: Band; // per day for a day pass, in total for a data plan
  days: Band;
  destinations?: readonly string[]; // only these; absent means every destination
}

export interface ChannelLimits {
  maxOptions: number | null; // null = no limit
  maxPriceRatio: string | null; // highest price ÷ lowest price; null = no limit
}

export interface ChannelRules extends ChannelLimits {
  listings: readonly ListingRule[];
}

const UNLIMITED = Infinity;
const ANY: Band = [1, Infinity];
const DAILY = 'DAILY_PACK';
const DATA = 'DATA_PACK';
const NOT_HK_MO = ['CN', 'TH', 'SG', 'VN'];
const HK_MO = ['HK-MO'];

export const groupingRules: Record<Channel, ChannelRules> = {
  SHOPEE: {
    maxOptions: 50,
    maxPriceRatio: '7',
    listings: [
      // 1/2/3GB a day: price follows days, so split by days.
      { type: DAILY, dataGb: [1, 3], days: [1, 3] },
      { type: DAILY, dataGb: [1, 3], days: [4, 10] },
      { type: DAILY, dataGb: [1, 3], days: [11, 30], destinations: NOT_HK_MO },
      // Hong Kong & Macau sells every day from 11 to 30: 60 options in one listing.
      { type: DAILY, dataGb: [1, 3], days: [11, 20], destinations: HK_MO },
      { type: DAILY, dataGb: [1, 3], days: [21, 30], destinations: HK_MO },
      // Unlimited, or 100GB a day: next to 1GB it would break 7x. China up to 10 days would reach 8.56x.
      { type: DAILY, dataGb: [UNLIMITED, UNLIMITED], days: [1, 7] },
      { type: DAILY, dataGb: [UNLIMITED, UNLIMITED], days: [8, 30] },
      { type: DAILY, dataGb: [100, 100], days: [1, 7] },
      { type: DAILY, dataGb: [100, 100], days: [8, 30] },
      // Data plans: price follows data, so split by data and keep every duration together.
      { type: DATA, dataGb: [1, 9], days: [1, 30] },
      { type: DATA, dataGb: [10, 50], days: [1, 30] },
    ],
  },
  LAZADA: {
    maxOptions: 60,
    maxPriceRatio: null,
    listings: [
      { type: DAILY, dataGb: [1, 3], days: [1, 30], destinations: NOT_HK_MO },
      // Hong Kong & Macau: 90 options, so split by days.
      { type: DAILY, dataGb: [1, 3], days: [1, 15], destinations: HK_MO },
      { type: DAILY, dataGb: [1, 3], days: [16, 30], destinations: HK_MO },
      { type: DAILY, dataGb: [UNLIMITED, UNLIMITED], days: [1, 30] },
      { type: DAILY, dataGb: [100, 100], days: [1, 30] },
      { type: DATA, dataGb: [1, 50], days: [1, 30] },
    ],
  },
  WEBSITE: {
    maxOptions: null,
    maxPriceRatio: null,
    listings: [
      { type: DAILY, dataGb: ANY, days: ANY },
      { type: DATA, dataGb: ANY, days: ANY },
    ],
  },
};
