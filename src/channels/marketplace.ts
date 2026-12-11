import type { Channel, Listing, Shop } from '../generated/prisma/client.js';
import type { Decimal } from '../shared/money.js';
import type { ChannelOrder } from '../orders/channel-order.js';

/** What we need from Shopee or Lazada, in our own words. Their field names stay behind it. */
export interface MarketplaceAdapter {
  /** Orders changed between the two times. */
  listUpdatedOrders(shop: Shop, from: Date, to: Date): Promise<string[]>;
  /** The order as it is now; null if the platform has no such order. */
  fetchOrder(shop: Shop, externalOrderId: string): Promise<ChannelOrder | null>;
  /** Sends the buyer a card through the platform chat. */
  sendEsim(shop: Shop, externalOrderId: string, card: DeliverableCard): Promise<void>;
  markShipped(shop: Shop, externalOrderId: string): Promise<void>;
  /** Every price of one listing in one call, so that a half-done change cannot break a limit. */
  pushPrices(shop: Shop, listing: Listing, prices: VariationPrice[]): Promise<void>;
  pushStock(shop: Shop, variation: { sku: string; externalSkuId: string | null }, inStock: boolean): Promise<void>;
}

export interface VariationPrice {
  sku: string;
  externalSkuId: string | null;
  priceMyr: Decimal;
}

/** A card as the buyer is told about it. */
export interface DeliverableCard {
  label: string; // Card 1 of 3
  plan: string;
  latestActivationAt: Date;
  lpa: string;
}

/** Also the injection token, which is why it is a class. */
export abstract class Marketplaces {
  abstract adapterFor(channel: Channel): MarketplaceAdapter;
}
