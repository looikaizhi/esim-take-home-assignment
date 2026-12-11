import { Injectable } from '@nestjs/common';
import type { Channel } from '../generated/prisma/client.js';
import { InMemoryMarketplace } from './in-memory-marketplace.js';
import { Marketplaces, type MarketplaceAdapter } from './marketplace.js';
import { ShopeeMarketplace } from './shopee/shopee-marketplace.js';

/** The marketplaces the system sells on. Lazada runs in memory until its client is written. */
@Injectable()
export class PlatformMarketplaces extends Marketplaces {
  private readonly lazada = new InMemoryMarketplace();

  constructor(private readonly shopee: ShopeeMarketplace) {
    super();
  }

  adapterFor(channel: Channel): MarketplaceAdapter {
    if (channel === 'SHOPEE') return this.shopee;
    if (channel === 'LAZADA') return this.lazada;
    throw new Error('The website is not a marketplace');
  }
}
