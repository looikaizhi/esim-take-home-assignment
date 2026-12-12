import { Injectable } from '@nestjs/common';
import type { Channel, Listing, Shop } from '../../src/generated/prisma/client.js';
import type { ChannelOrder } from '../../src/orders/channel-order.js';
import type { ChannelSettlement } from '../../src/finance/channel-settlement.js';
import type { ChannelRefund } from '../../src/refunds/channel-refund.js';
import { chatMessage } from '../../src/channels/chat-message.js';
import { Marketplaces, type DeliverableCard, type MarketplaceAdapter, type VariationPrice } from '../../src/channels/marketplace.js';

/**
 * Shopee or Lazada, in memory, for the tests of what the system does with an order whatever its
 * platform. It holds what a test gives it, and records what the system sends.
 */
export class InMemoryMarketplace implements MarketplaceAdapter {
  private readonly orders = new Map<string, { order: ChannelOrder; refunds: ChannelRefund[]; updatedAt: Date }>();
  private readonly settlements = new Map<string, ChannelSettlement>();
  readonly polls: { shopCode: string; from: Date; to: Date }[] = [];
  readonly messages: { shopCode: string; externalOrderId: string; text: string }[] = [];
  readonly shipped: { shopCode: string; externalOrderId: string }[] = [];
  readonly pricePushes: { shopCode: string; listingCode: string; prices: [string, string][] }[] = [];
  readonly stockPushes: { shopCode: string; sku: string; inStock: boolean }[] = [];

  async isConnected(): Promise<boolean> {
    return true;
  }

  /** The platform now holds this version of the order and its refunds, last changed at updatedAt. */
  put(shop: Shop, order: ChannelOrder, updatedAt: Date, refunds: ChannelRefund[]): void {
    this.orders.set(`${shop.id}|${order.externalOrderId}`, { order, refunds, updatedAt });
  }

  /** The platform now reports this money for the order. */
  settle(shop: Shop, externalOrderId: string, settlement: ChannelSettlement): void {
    this.settlements.set(`${shop.id}|${externalOrderId}`, settlement);
  }

  async listUpdatedOrders(shop: Shop, from: Date, to: Date): Promise<string[]> {
    this.polls.push({ shopCode: shop.code, from, to });
    return [...this.orders.entries()]
      .filter(([key, { updatedAt }]) => key.startsWith(`${shop.id}|`) && updatedAt >= from && updatedAt <= to)
      .map(([, { order }]) => order.externalOrderId);
  }

  async fetchOrder(shop: Shop, externalOrderId: string): Promise<ChannelOrder | null> {
    return this.orders.get(`${shop.id}|${externalOrderId}`)?.order ?? null;
  }

  async fetchRefunds(shop: Shop, externalOrderId: string): Promise<ChannelRefund[]> {
    return this.orders.get(`${shop.id}|${externalOrderId}`)?.refunds ?? [];
  }

  async fetchSettlement(shop: Shop, externalOrderId: string): Promise<ChannelSettlement | null> {
    return this.settlements.get(`${shop.id}|${externalOrderId}`) ?? null;
  }

  async sendEsim(shop: Shop, externalOrderId: string, card: DeliverableCard): Promise<void> {
    this.messages.push({ shopCode: shop.code, externalOrderId, text: chatMessage(card) });
  }

  async pushPrices(shop: Shop, listing: Listing, prices: VariationPrice[]): Promise<void> {
    this.pricePushes.push({
      shopCode: shop.code,
      listingCode: listing.code,
      prices: prices.map((p): [string, string] => [p.sku, p.priceMyr.toFixed(2)]),
    });
  }

  async pushStock(shop: Shop, _listing: Listing, variation: { sku: string }, inStock: boolean): Promise<void> {
    this.stockPushes.push({ shopCode: shop.code, sku: variation.sku, inStock });
  }

  async markShipped(shop: Shop, externalOrderId: string): Promise<void> {
    this.shipped.push({ shopCode: shop.code, externalOrderId });
  }
}

@Injectable()
export class InMemoryMarketplaces extends Marketplaces {
  private readonly byChannel = { SHOPEE: new InMemoryMarketplace(), LAZADA: new InMemoryMarketplace() };

  adapterFor(channel: Channel): InMemoryMarketplace {
    if (channel === 'WEBSITE') throw new Error('The website is not a marketplace');
    return this.byChannel[channel];
  }
}
