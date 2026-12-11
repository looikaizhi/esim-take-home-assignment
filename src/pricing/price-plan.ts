import { checkListing } from '../catalog/grouping.js';
import { groupingRules } from '../catalog/grouping-rules.js';
import { channelNames } from '../catalog/listing-text.js';
import type { Channel, ListingVariation, ProviderProduct } from '../generated/prisma/client.js';
import { Decimal } from '../shared/money.js';
import { targetPriceMyr, type Pricing } from './target-price.js';

/** A cost change that moves the price by more than this waits for an admin. */
const MAX_AUTOMATIC_CHANGE = new Decimal('0.20');

type PricedVariation = ListingVariation & { product: ProviderProduct };

export interface PlannedPrice {
  variation: PricedVariation;
  /** The price buyers should see. */
  priceMyr: Decimal;
  /** The new default price, while it waits for an admin; the published price stays meanwhile. */
  held: Decimal | null;
}

/**
 * The prices one listing should show: an admin's price as it is; otherwise the cost marked up,
 * unless that moves the published price by more than 20% and no admin has approved it.
 */
export function planPrices(
  variations: PricedVariation[],
  pricing: Pricing,
  approved: ReadonlySet<string> = new Set(),
): PlannedPrice[] {
  return variations.map((variation) => {
    const target = targetPriceMyr(variation.product.netPriceUsd, variation.priceOverrideMyr, pricing);
    const published = variation.publishedPriceMyr;
    if (variation.priceOverrideMyr || !published || approved.has(variation.id)) {
      return { variation, priceMyr: target, held: null };
    }
    const moved = target.minus(published).abs().div(published);
    return moved.gt(MAX_AUTOMATIC_CHANGE)
      ? { variation, priceMyr: published, held: target }
      : { variation, priceMyr: target, held: null };
  });
}

/** What the listing's channel would refuse in these prices; empty when nothing. */
export function priceProblems(channel: Channel, listingCode: string, prices: PlannedPrice[]): string[] {
  const limits = { maxOptions: null, maxPriceRatio: groupingRules[channel].maxPriceRatio };
  return checkListing(
    channelNames[channel],
    limits,
    listingCode,
    prices.map((p) => ({ dataOption: p.variation.dataOption, daysOption: p.variation.daysOption, priceMyr: p.priceMyr })),
  );
}
