import type { Channel, Listing, Shop } from '../generated/prisma/client.js';
import type { Decimal } from '../shared/money.js';
import type { ChannelOrder } from '../orders/channel-order.js';
import type { ChannelSettlement } from '../finance/channel-settlement.js';
import type { ChannelRefund } from '../refunds/channel-refund.js';

/** What we need from Shopee or Lazada, in our own words. Their field names stay behind it. */
export interface MarketplaceAdapter {
  /** Whether the shop can be called now: a seller may have to authorize us first. */
  isConnected(shop: Shop): Promise<boolean>;
  /** Orders changed between the two times, their refunds included. */
  listUpdatedOrders(shop: Shop, from: Date, to: Date): Promise<string[]>;
  /** The order as it is now; null if the platform has no such order. */
  fetchOrder(shop: Shop, externalOrderId: string): Promise<ChannelOrder | null>;
  /** Every refund of the order, as it is now. */
  fetchRefunds(shop: Shop, externalOrderId: string): Promise<ChannelRefund[]>;
  /** The order's money so far; null while the platform has reported none. */
  fetchSettlement(shop: Shop, externalOrderId: string): Promise<ChannelSettlement | null>;
  /** Sends the buyer a card through the platform chat. */
  sendEsim(shop: Shop, externalOrderId: string, card: DeliverableCard): Promise<void>;
  markShipped(shop: Shop, externalOrderId: string): Promise<void>;
  /**
   * Every price of one listing at once, so that a half-done change cannot break a limit: in one
   * call on Shopee, and in calls of 50 on Lazada, which has no price-range limit to break.
   */
  pushPrices(shop: Shop, listing: Listing, prices: VariationPrice[]): Promise<void>;
  pushStock(shop: Shop, listing: Listing, variation: { sku: string; externalSkuId: string | null }, inStock: boolean): Promise<void>;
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
