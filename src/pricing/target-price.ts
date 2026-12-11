import { roundMoney, type Decimal } from '../shared/money.js';

export interface Pricing {
  markup: Decimal;
  usdToMyr: Decimal;
}

/** The price we want buyers to see: the admin's price, or the cost marked up and converted. */
export function targetPriceMyr(netPriceUsd: Decimal, overrideMyr: Decimal | null, pricing: Pricing): Decimal {
  return overrideMyr ?? roundMoney(netPriceUsd.times(pricing.markup).times(pricing.usdToMyr));
}
