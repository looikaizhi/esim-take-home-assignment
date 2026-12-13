import { Injectable } from '@nestjs/common';
import { Config } from '../shared/config.js';
import { Database } from '../shared/database.js';
import { parseMoney, type Decimal } from '../shared/money.js';
import { planPrices, priceProblems, type Approvals, type PlannedPrice } from './price-plan.js';
import { PricePublisher } from './price-publisher.js';
import { targetPriceMyr } from './target-price.js';
import { lockListing } from './lock-listing.js';

/** An admin asked for a price that is none, or that its channel refuses. */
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
   * then counts as approved at what it is now. Publishes the listing at once. Refused when the listing's prices would
   * then break its channel's limit, unless they do already: it can take more than one price to
   * mend that, and none is published until it is. A price that the channel does not take now is sent
   * again by the publish job; a default price that it does not take, or that changes before the
   * listing's turn, leaves everything as it was.
   */
  async setOverride(variationId: string, priceMyr: string | null): Promise<void> {
    const price = priceMyr === null ? null : amountOrRefuse(priceMyr);
    if (price && !price.gt(0)) throw new PriceRefused('A price must be more than 0');
    // Checked and saved holding the listing, so that two admins' prices are checked one after the other.
    const { variation, approved } = await this.database.$transaction(async (tx) => {
      const { listingId } = await tx.listingVariation.findUniqueOrThrow({ where: { id: variationId }, select: { listingId: true } });
      await lockListing(tx, listingId);
      const variation = await tx.listingVariation.findUniqueOrThrow({
        where: { id: variationId },
        include: { listing: { include: { shop: true, variations: { include: { product: true } } } } },
      });
      const { listing } = variation;
      const withOverride = listing.variations.map((v) => (v.id === variationId ? { ...v, priceOverrideMyr: price } : v));
      const { product } = listing.variations.find((v) => v.id === variationId)!;
      const approved: Approvals = new Map(price === null ? [[variationId, targetPriceMyr(product.netPriceUsd, null, this.config.pricing)]] : []);
      const problemsOf = (prices: PlannedPrice[]) => priceProblems(listing.shop.channel, listing.code, prices);
      const problems = problemsOf(planPrices(withOverride, this.config.pricing, approved));
      const isPaused = problemsOf(planPrices(listing.variations, this.config.pricing)).length > 0;
      if (problems.length > 0 && !isPaused) throw new PriceRefused(problems.join('; '));
      await tx.listingVariation.update({ where: { id: variationId }, data: { priceOverrideMyr: price } });
      return { variation, approved };
    });
    const { listing } = variation;
    const published = await this.publisher.publishPrices(listing.id, approved);
    const why = published.priceError ?? published.problems[0] ?? (published.changedSinceApproval.length > 0 ? 'it has changed again, look at it first' : null);
    if (price === null && why) {
      // Left like this it would wait for approval, as if its cost had changed: it gets its old price
      // back, checked as any price set, unless another admin set one while this one waited its turn.
      const restored = await this.database.$transaction(async (tx) => {
        await lockListing(tx, listing.id);
        const variations = await tx.listingVariation.findMany({ where: { listingId: listing.id }, include: { product: true } });
        if (variations.find((v) => v.id === variationId)!.priceOverrideMyr !== null) return true;
        const back = variations.map((v) => (v.id === variationId ? { ...v, priceOverrideMyr: variation.priceOverrideMyr } : v));
        if (priceProblems(listing.shop.channel, listing.code, planPrices(back, this.config.pricing)).length > 0) return false;
        await tx.listingVariation.update({ where: { id: variationId }, data: { priceOverrideMyr: variation.priceOverrideMyr } });
        return true;
      });
      throw new PriceRefused(
        restored
          ? `It keeps its price, as the default one could not be published: ${why}`
          : `The default price could not be published (${why}), and its old one would now break the listing's limits: it waits for approval`,
      );
    }
  }

  /**
   * Publishes cost changes that moved the prices of these options by more than 20%: those of one
   * listing together, as they may keep its channel's limit only together. Each comes with the
   * price the admin saw, and is checked when its listing gets its turn: one whose cost changed again
   * by more than 20% meanwhile still waits, and this throws once the others are published. One that
   * moved less, or that another admin set a price for, needs no approval and is published as is.
   * An approval is not kept: when the channel does not take the prices, this throws once the others
   * are published, and the admin approves again.
   */
  async approve(seen: { variationId: string; priceMyr: string }[]): Promise<void> {
    const approved: Approvals = new Map(seen.map(({ variationId, priceMyr }) => [variationId, amountOrRefuse(priceMyr)]));
    const variations = await this.database.listingVariation.findMany({
      where: { id: { in: [...approved.keys()] } },
      include: { listing: { include: { shop: true } } },
    });
    if (variations.length < approved.size) throw new PriceRefused('One of these prices is gone: look again');
    const refused: string[] = [];
    for (const listing of new Map(variations.map((v) => [v.listingId, v.listing])).values()) {
      const { problems, priceError, changedSinceApproval } = await this.publisher.publishPrices(listing.id, approved);
      refused.push(...changedSinceApproval.map((sku) => `The price of ${sku} has changed again: look at it first`));
      refused.push(...problems);
      if (priceError) refused.push(`${listing.title} (${listing.shop.code}) is not published, approve it again: ${priceError}`);
    }
    if (refused.length > 0) throw new PriceRefused(refused.join('; '));
  }

  /** Sends a listing's prices and stock again now, instead of waiting for the publish job. */
  async publish(listingId: string): Promise<void> {
    const { problems, priceError } = await this.publisher.publishPrices(listingId);
    const stockError = await this.publisher.publishStock(listingId);
    const why = [...problems, priceError, stockError].filter((reason) => reason !== null);
    if (why.length > 0) throw new PriceRefused(`Not published: ${why.join('; ')}`);
  }
}

function amountOrRefuse(text: string): Decimal {
  try {
    return parseMoney(text);
  } catch (error) {
    throw new PriceRefused((error as Error).message);
  }
}
