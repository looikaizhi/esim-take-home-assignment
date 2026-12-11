import { Injectable } from '@nestjs/common';
import { Config } from '../shared/config.js';
import { Database } from '../shared/database.js';
import { Decimal, roundMoney } from '../shared/money.js';
import { planPrices, priceProblems } from './price-plan.js';

export interface PricingIssue {
  kind: 'needs-approval' | 'paused' | 'push-error' | 'below-cost';
  shopCode: string;
  listingCode: string;
  sku: string | null; // null: the whole listing
  detail: string;
}

/** Everything about prices that needs a person, worked out from the data each time. */
@Injectable()
export class PricingIssues {
  constructor(
    private readonly database: Database,
    private readonly config: Config,
  ) {}

  async list(): Promise<PricingIssue[]> {
    const listings = await this.database.listing.findMany({
      include: { shop: true, variations: { include: { product: true } } },
    });
    const issues: PricingIssue[] = [];
    for (const listing of listings) {
      const at = { shopCode: listing.shop.code, listingCode: listing.code };
      const prices = planPrices(listing.variations, this.config.pricing);
      const problems = priceProblems(listing.shop.channel, listing.code, prices);
      if (problems.length > 0) issues.push({ kind: 'paused', ...at, sku: null, detail: problems.join('; ') });

      const keep = new Decimal(1).minus(this.config.feeRates[listing.shop.channel]);
      for (const { variation, priceMyr, held } of prices) {
        if (held) {
          const published = variation.publishedPriceMyr!;
          const change = held.minus(published).div(published).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
          const sign = change.gte(0) ? '+' : '';
          issues.push({
            kind: 'needs-approval',
            ...at,
            sku: variation.sku,
            detail: `RM ${published.toFixed(2)} → RM ${held.toFixed(2)} (${sign}${change.toFixed(2)}%)`,
          });
        }
        if (variation.pushError) issues.push({ kind: 'push-error', ...at, sku: variation.sku, detail: variation.pushError });
        const left = roundMoney(priceMyr.times(keep));
        const cost = roundMoney(variation.product.netPriceUsd.times(this.config.pricing.usdToMyr));
        if (left.lt(cost)) {
          issues.push({
            kind: 'below-cost',
            ...at,
            sku: variation.sku,
            detail: `RM ${left.toFixed(2)} after the fee, cost RM ${cost.toFixed(2)}`,
          });
        }
      }
    }
    return issues.sort((a, b) => (`${a.kind}${a.sku ?? a.listingCode}${a.shopCode}` < `${b.kind}${b.sku ?? b.listingCode}${b.shopCode}` ? -1 : 1));
  }
}
