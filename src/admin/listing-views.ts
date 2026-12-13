import { changeInPercent, listingPrices, type ListingWithProducts, type OptionPrice } from '../pricing/listing-prices.js';
import { pushErrorOf } from '../pricing/price-publisher.js';
import type { Config } from '../shared/config.js';
import { Decimal } from '../shared/money.js';
import type { ListingDetail, ListingSummary, OptionDetail, PriceChange } from './api.js';

type Settings = Pick<Config, 'pricing' | 'feeRates'>;

/** For the list of a shop's listings. */
export function listingSummary(listing: ListingWithProducts, settings: Settings): ListingSummary {
  const { problems, options } = listingPrices(listing, settings);
  const published = options.flatMap(({ variation }) => variation.publishedPriceMyr ?? []);
  return {
    id: listing.id,
    code: listing.code,
    title: listing.title,
    optionCount: options.length,
    lowestMyr: published.length > 0 ? Decimal.min(...published).toFixed(2) : null,
    highestMyr: published.length > 0 ? Decimal.max(...published).toFixed(2) : null,
    paused: problems.length > 0,
    needApproval: options.filter((option) => option.held).length,
    pushErrors: options.filter((option) => pushErrorOf(option.variation)).length,
    belowCost: options.filter((option) => option.belowCost).length,
  };
}

/** A listing with its options. */
export function listingDetail(listing: ListingWithProducts, settings: Settings): ListingDetail {
  const { problems, options } = listingPrices(listing, settings);
  return {
    id: listing.id,
    title: listing.title,
    shopCode: listing.shop.code,
    channel: listing.shop.channel,
    problem: problems.length > 0 ? problems.join('; ') : null,
    options: [...options].sort(asListed).map((option) => optionDetail(option, problems.length > 0)),
  };
}

function optionDetail(option: OptionPrice, paused: boolean): OptionDetail {
  const { variation, held, priceMyr } = option;
  const target = held ?? priceMyr;
  const published = variation.publishedPriceMyr;
  return {
    variationId: variation.id,
    sku: variation.sku,
    data: variation.dataOption,
    days: variation.daysOption,
    costMyr: option.costMyr.toFixed(2),
    defaultMyr: option.defaultMyr.toFixed(2),
    overrideMyr: variation.priceOverrideMyr?.toFixed(2) ?? null,
    targetMyr: target.toFixed(2),
    publishedMyr: published?.toFixed(2) ?? null,
    onSale: variation.product.active,
    state: stateOf(option, paused),
    needsApproval: held !== null,
    pushError: pushErrorOf(variation),
    belowCost: option.belowCost,
  };
}

function stateOf({ variation, held, priceMyr }: OptionPrice, paused: boolean): OptionDetail['state'] {
  if (paused) return 'paused';
  if (held) return 'needs-approval';
  if (pushErrorOf(variation)) return 'push-error';
  return variation.publishedPriceMyr?.eq(priceMyr) ? 'published' : 'to-publish';
}

/** Cost changes that move a price too far to be published by themselves. */
export function priceChanges(listing: ListingWithProducts, settings: Settings): PriceChange[] {
  return [...listingPrices(listing, settings).options].sort(asListed).flatMap(({ variation, held }) => {
    const published = variation.publishedPriceMyr;
    if (!held || !published) return [];
    return {
      variationId: variation.id,
      sku: variation.sku,
      listingId: listing.id,
      title: listing.title,
      shopCode: listing.shop.code,
      channel: listing.shop.channel,
      publishedMyr: published.toFixed(2),
      newMyr: held.toFixed(2),
      change: changeInPercent(published, held),
    };
  });
}

/** As options appear on a listing: by data, then by days. */
const asListed = ({ variation: { product: a } }: OptionPrice, { variation: { product: b } }: OptionPrice) =>
  (a.quotaGb ?? Infinity) - (b.quotaGb ?? Infinity) || a.usageDays - b.usageDays;
