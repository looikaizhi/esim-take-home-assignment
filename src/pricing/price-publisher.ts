import { Injectable } from '@nestjs/common';
import { Marketplaces } from '../channels/marketplace.js';
import { Config } from '../shared/config.js';
import { Database } from '../shared/database.js';
import { errorLine } from '../shared/error-line.js';
import { planPrices, priceProblems, staleApprovals, type Approvals } from './price-plan.js';

/**
 * Sends a listing's prices and stock to its channel, and records them as what buyers see only
 * once the channel has taken them. A push that fails is kept, as priceError or stockError, and
 * tried again by the next run; one that dies halfway is simply sent again. Each kind keeps its own,
 * so that one failing never hides that the other may have been taken.
 *
 * The pushes of one listing go one at a time, each planned once the one before is answered:
 * otherwise an earlier answer could record an old price over a newer one, a push could be skipped
 * because the price before it was not recorded yet, or the channel could take two pushes in the
 * other order. This holds within one process, which is how the system runs.
 */
@Injectable()
export class PricePublisher {
  /** Per listing, the last push queued: the next one starts once it is over. */
  private readonly queued = new Map<string, Promise<unknown>>();

  constructor(
    private readonly database: Database,
    private readonly config: Config,
    private readonly marketplaces: Marketplaces,
  ) {}

  /**
   * Publishes the listing's planned prices in one call, unless they would break the channel's
   * limit: then nothing of the listing is published. An approval is checked when the listing gets
   * its turn: one whose price has changed while it waited is not used. Returns what stopped it, if
   * anything.
   */
  publishPrices(listingId: string, approved: Approvals = new Map()): Promise<PublishResult> {
    return this.inTurn(listingId, () => this.pushPrices(listingId, approved));
  }

  /** In stock while the provider sells its product. Returns why the channel did not take it, if so. */
  publishStock(listingId: string): Promise<string | null> {
    return this.inTurn(listingId, () => this.pushStock(listingId));
  }

  private inTurn<T>(listingId: string, push: () => Promise<T>): Promise<T> {
    const turn = (this.queued.get(listingId) ?? Promise.resolve()).then(push);
    const settled = turn.catch(() => undefined);
    this.queued.set(listingId, settled);
    void settled.then(() => {
      if (this.queued.get(listingId) === settled) this.queued.delete(listingId);
    });
    return turn;
  }

  private async pushPrices(listingId: string, approved: Approvals): Promise<PublishResult> {
    const listing = await this.database.listing.findUniqueOrThrow({
      where: { id: listingId },
      include: { shop: true, variations: { include: { product: true }, orderBy: { sku: 'asc' } } },
    });
    const prices = planPrices(listing.variations, this.config.pricing, approved);
    const changedSinceApproval = staleApprovals(prices, approved);
    const result = (problems: string[], priceError: string | null) => ({ problems, priceError, changedSinceApproval });
    const problems = priceProblems(listing.shop.channel, listing.code, prices);
    if (problems.length > 0) return result(problems, null);
    // A push that failed is sent again even when the price is back where it was: the channel may have taken it.
    const changed = prices.some(({ variation, priceMyr }) => !variation.publishedPriceMyr?.eq(priceMyr) || variation.priceError !== null);
    if (!changed) return result([], null);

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
      const priceError = errorLine(error);
      await this.database.listingVariation.updateMany({ where: { listingId }, data: { priceError } });
      return result([], `${PRICE}${priceError}`);
    }
    await this.database.$transaction(
      prices.map((p) =>
        this.database.listingVariation.update({ where: { id: p.variation.id }, data: { publishedPriceMyr: p.priceMyr, priceError: null } }),
      ),
    );
    return result([], null);
  }

  private async pushStock(listingId: string): Promise<string | null> {
    let stockError: string | null = null;
    const listing = await this.database.listing.findUniqueOrThrow({
      where: { id: listingId },
      include: { shop: true, variations: { include: { product: true } } },
    });
    for (const variation of listing.variations) {
      const inStock = variation.product.active;
      if (variation.publishedInStock === inStock && variation.stockError === null) continue;
      try {
        if (listing.shop.channel !== 'WEBSITE') {
          await this.marketplaces.adapterFor(listing.shop.channel).pushStock(listing.shop, listing, variation, inStock);
        }
        await this.database.listingVariation.update({ where: { id: variation.id }, data: { publishedInStock: inStock, stockError: null } });
      } catch (error) {
        const line = errorLine(error);
        stockError = `${STOCK}${line}`;
        await this.database.listingVariation.update({ where: { id: variation.id }, data: { stockError: line } });
      }
    }
    return stockError;
  }
}

const PRICE = 'Price: ';
const STOCK = 'Stock: ';

/** Why an option's price or stock is not published, both when both failed: for admins. */
export function pushErrorOf(variation: { priceError: string | null; stockError: string | null }): string | null {
  const said = [variation.priceError && `${PRICE}${variation.priceError}`, variation.stockError && `${STOCK}${variation.stockError}`];
  return said.filter((text) => text !== null).join('; ') || null;
}

export interface PublishResult {
  /** The channel's limits the planned prices would break: nothing was published. */
  problems: string[];
  /** Why the channel did not take them; the job sends them again. */
  priceError: string | null;
  /** SKUs approved at a price that is no longer theirs: they still wait for an admin. */
  changedSinceApproval: string[];
}
