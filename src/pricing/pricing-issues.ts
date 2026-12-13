import { Injectable } from '@nestjs/common';
import { Config } from '../shared/config.js';
import { Database } from '../shared/database.js';
import { changeInPercent, listingData, listingPrices, type OptionPrice } from './listing-prices.js';
import { pushErrorOf } from './price-publisher.js';

export interface PricingIssue {
  kind: 'needs-approval' | 'paused' | 'push-error' | 'below-cost';
  shopCode: string;
  listingId: string;
  listingCode: string;
  sku: string | null; // null: the whole listing
  detail: string;
  /** The options whose price is the cause, with the price they are to have: for one that needs approval, the new one. */
  options: { variationId: string; sku: string; priceMyr: string }[];
}

/** Everything about prices that needs a person, worked out from the data each time. */
@Injectable()
export class PricingIssues {
  constructor(
    private readonly database: Database,
    private readonly config: Config,
  ) {}

  async list(): Promise<PricingIssue[]> {
    const issues: PricingIssue[] = [];
    for (const listing of await this.database.listing.findMany({ include: listingData })) {
      const at = { shopCode: listing.shop.code, listingId: listing.id, listingCode: listing.code };
      const { problems, options } = listingPrices(listing, this.config);
      const option = ({ variation, priceMyr, held }: OptionPrice) => ({ variationId: variation.id, sku: variation.sku, priceMyr: (held ?? priceMyr).toFixed(2) });
      if (problems.length > 0) issues.push({ kind: 'paused', ...at, sku: null, detail: problems.join('; '), options: options.map(option) });

      for (const price of options) {
        const { variation, held, priceMyr, leftMyr, onSaleLeftMyr, costMyr, belowCost } = price;
        const of = { ...at, sku: variation.sku, options: [option(price)] };
        if (held) {
          const published = variation.publishedPriceMyr!;
          issues.push({
            kind: 'needs-approval',
            ...of,
            detail: `RM ${published.toFixed(2)} → RM ${held.toFixed(2)} (${changeInPercent(published, held)})`,
          });
        }
        const pushError = pushErrorOf(variation);
        if (pushError) issues.push({ kind: 'push-error', ...of, detail: pushError });
        if (belowCost) {
          // The price buyers see now, while it is not the planned one yet, and the planned one: whichever leaves too little.
          const onSale = onSaleLeftMyr?.lt(costMyr) ? `on sale at RM ${variation.publishedPriceMyr!.toFixed(2)}: RM ${onSaleLeftMyr.toFixed(2)} after the fee` : null;
          const planned = leftMyr.lt(costMyr) ? `${onSale ? `to be RM ${priceMyr.toFixed(2)}: ` : ''}RM ${leftMyr.toFixed(2)} after the fee` : null;
          const losing = [onSale, planned];
          issues.push({ kind: 'below-cost', ...of, detail: `${losing.filter((text) => text !== null).join('; ')}, cost RM ${costMyr.toFixed(2)}` });
        }
      }
    }
    return issues.sort((a, b) => (`${a.kind}${a.sku ?? a.listingCode}${a.shopCode}` < `${b.kind}${b.sku ?? b.listingCode}${b.shopCode}` ? -1 : 1));
  }
}
