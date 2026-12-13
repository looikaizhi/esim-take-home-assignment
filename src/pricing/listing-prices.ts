import type { Prisma } from '../generated/prisma/client.js';
import type { Config } from '../shared/config.js';
import { Decimal, roundMoney } from '../shared/money.js';
import { planPrices, priceProblems, type PlannedPrice } from './price-plan.js';
import { targetPriceMyr } from './target-price.js';

/** What a listing's prices are worked out from. */
export const listingData = {
  shop: true,
  variations: { include: { product: true } },
} satisfies Prisma.ListingInclude;

export type ListingWithProducts = Prisma.ListingGetPayload<{ include: typeof listingData }>;

export interface OptionPrice extends PlannedPrice {
  /** The price it has unless an admin sets one. */
  defaultMyr: Decimal;
  costMyr: Decimal;
  /** What is left of its price after the channel's fee. */
  leftMyr: Decimal;
  /** What is left after the fee of the price buyers see now, while it is another: one not published yet. */
  onSaleLeftMyr: Decimal | null;
  /** Its price, or the one buyers see now, leaves less than the eSIM costs. */
  belowCost: boolean;
}

export interface ListingPrices {
  /** Limits of its channel that its prices would break: until they do not, nothing of it is published. */
  problems: string[];
  options: OptionPrice[];
}

/** The prices a listing should show now, and all that is known about them. */
export function listingPrices(listing: ListingWithProducts, config: Pick<Config, 'pricing' | 'feeRates'>): ListingPrices {
  const prices = planPrices(listing.variations, config.pricing);
  const keep = new Decimal(1).minus(config.feeRates[listing.shop.channel]);
  return {
    problems: priceProblems(listing.shop.channel, listing.code, prices),
    options: prices.map((price) => {
      const { netPriceUsd } = price.variation.product;
      const costMyr = roundMoney(netPriceUsd.times(config.pricing.usdToMyr));
      const leftMyr = roundMoney(price.priceMyr.times(keep));
      const onSale = price.variation.publishedPriceMyr;
      const onSaleLeftMyr = onSale && !onSale.eq(price.priceMyr) ? roundMoney(onSale.times(keep)) : null;
      const belowCost = leftMyr.lt(costMyr) || (onSaleLeftMyr?.lt(costMyr) ?? false);
      return { ...price, defaultMyr: targetPriceMyr(netPriceUsd, null, config.pricing), costMyr, leftMyr, onSaleLeftMyr, belowCost };
    }),
  };
}

/** "+28.05%", from what buyers see to a new price. */
export function changeInPercent(from: Decimal, to: Decimal): string {
  const change = to.minus(from).div(from).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  return `${change.gte(0) ? '+' : ''}${change.toFixed(2)}%`;
}
