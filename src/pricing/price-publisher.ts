import { Injectable } from '@nestjs/common';
import { Marketplaces } from '../channels/marketplace.js';
import { Config } from '../shared/config.js';
import { Database } from '../shared/database.js';
import { errorLine } from '../shared/error-line.js';
import { planPrices, priceProblems } from './price-plan.js';

/**
 * Sends a listing's prices and stock to its channel, and records them as what buyers see only
 * once the channel has taken them. A push that fails is kept as pushError and tried again by the
 * next run; one that dies halfway is simply sent again.
 */
@Injectable()
export class PricePublisher {
  constructor(
    private readonly database: Database,
    private readonly config: Config,
    private readonly marketplaces: Marketplaces,
  ) {}

  /**
   * Publishes the listing's planned prices in one call, unless they would break the channel's
   * limit: then nothing of the listing is published. Returns what stopped it, if anything.
   */
  async publishPrices(listingId: string, approved: ReadonlySet<string> = new Set()): Promise<PublishResult> {
    const listing = await this.database.listing.findUniqueOrThrow({
      where: { id: listingId },
      include: { shop: true, variations: { include: { product: true }, orderBy: { sku: 'asc' } } },
    });
    const prices = planPrices(listing.variations, this.config.pricing, approved);
    const problems = priceProblems(listing.shop.channel, listing.code, prices);
    if (problems.length > 0) return { problems, pushError: null };
    // A push that failed is sent again even when the price is back where it was: the channel may have taken it.
    const changed = prices.some(({ variation, priceMyr }) => !variation.publishedPriceMyr?.eq(priceMyr) || variation.pushError?.startsWith(PRICE));
    if (!changed) return { problems: [], pushError: null };

    try {
      if (listing.shop.channel !== 'WEBSITE') {
        // The website shows our prices as soon as we write them: nothing to send.
        await this.marketplaces.adapterFor(listing.shop.channel).pushPrices(
          listing.shop,
          listing,
          prices.map((p) => ({ sku: p.variation.sku, externalSkuId: p.variation.externalSkuId, priceMyr: p.priceMyr })),
        );
      }
    } catch (error) {
      const pushError = `${PRICE}${errorLine(error)}`;
      await this.database.listingVariation.updateMany({ where: { listingId }, data: { pushError } });
      return { problems: [], pushError };
    }
    await this.database.$transaction([
      ...prices.map((p) =>
        this.database.listingVariation.update({ where: { id: p.variation.id }, data: { publishedPriceMyr: p.priceMyr } }),
      ),
      clearErrors(this.database, { listingId }, PRICE),
    ]);
    return { problems: [], pushError: null };
  }

  /** In stock while the provider sells its product. Returns why the channel did not take it, if so. */
  async publishStock(listingId: string): Promise<string | null> {
    let stockError: string | null = null;
    const listing = await this.database.listing.findUniqueOrThrow({
      where: { id: listingId },
      include: { shop: true, variations: { include: { product: true } } },
    });
    for (const variation of listing.variations) {
      const inStock = variation.product.active;
      if (variation.publishedInStock === inStock && !variation.pushError?.startsWith(STOCK)) continue;
      try {
        if (listing.shop.channel !== 'WEBSITE') {
          await this.marketplaces.adapterFor(listing.shop.channel).pushStock(listing.shop, listing, variation, inStock);
        }
        await this.database.$transaction([
          this.database.listingVariation.update({ where: { id: variation.id }, data: { publishedInStock: inStock } }),
          clearErrors(this.database, { id: variation.id }, STOCK),
        ]);
      } catch (error) {
        stockError = `${STOCK}${errorLine(error)}`;
        await this.database.listingVariation.update({ where: { id: variation.id }, data: { pushError: stockError } });
      }
    }
    return stockError;
  }
}

/** One pushError holds the latest failure, of a price or a stock push; a success clears its own kind. */
const PRICE = 'Price: ';
const STOCK = 'Stock: ';

function clearErrors(database: Database, where: { listingId: string } | { id: string }, kind: string) {
  return database.listingVariation.updateMany({ where: { ...where, pushError: { startsWith: kind } }, data: { pushError: null } });
}

export interface PublishResult {
  /** The channel's limits the planned prices would break: nothing was published. */
  problems: string[];
  /** Why the channel did not take them; the job sends them again. */
  pushError: string | null;
}
