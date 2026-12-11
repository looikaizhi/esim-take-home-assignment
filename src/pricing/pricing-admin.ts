import { Injectable } from '@nestjs/common';
import { Config } from '../shared/config.js';
import { Database } from '../shared/database.js';
import { parseMoney } from '../shared/money.js';
import { planPrices, priceProblems } from './price-plan.js';
import { PricePublisher } from './price-publisher.js';

/** An admin asked for a price its channel would refuse. */
export class PriceRefused extends Error {}

/** What an admin can do about prices. */
@Injectable()
export class PricingAdmin {
  constructor(
    private readonly database: Database,
    private readonly config: Config,
    private readonly publisher: PricePublisher,
  ) {}

  /**
   * Sets this option's price on its channel, or with null goes back to the default price, which
   * then counts as approved. Publishes the listing at once. Refused when the listing's prices would
   * then break its channel's limit. A push that fails is sent again by the publish job.
   */
  async setOverride(variationId: string, priceMyr: string | null): Promise<void> {
    const price = priceMyr === null ? null : parseMoney(priceMyr);
    if (price && !price.gt(0)) throw new PriceRefused('A price must be more than 0');
    const variation = await this.database.listingVariation.findUniqueOrThrow({
      where: { id: variationId },
      include: { listing: { include: { shop: true, variations: { include: { product: true } } } } },
    });
    const { listing } = variation;
    const withOverride = listing.variations.map((v) => (v.id === variationId ? { ...v, priceOverrideMyr: price } : v));
    const approved = new Set(price === null ? [variationId] : []);
    const problems = priceProblems(listing.shop.channel, listing.code, planPrices(withOverride, this.config.pricing, approved));
    if (problems.length > 0) throw new PriceRefused(problems.join('; '));

    await this.database.listingVariation.update({ where: { id: variationId }, data: { priceOverrideMyr: price } });
    await this.publisher.publishPrices(listing.id, approved);
  }

  /**
   * Publishes a cost change that moved this option's price by more than 20%. An approval is not
   * kept: when the channel does not take the price, this throws, and the admin approves again.
   */
  async approve(variationId: string): Promise<void> {
    const { listingId } = await this.database.listingVariation.findUniqueOrThrow({ where: { id: variationId } });
    const { problems, pushError } = await this.publisher.publishPrices(listingId, new Set([variationId]));
    if (problems.length > 0) throw new PriceRefused(problems.join('; '));
    if (pushError) throw new Error(`Not published, approve again: ${pushError}`);
  }
}
