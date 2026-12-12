import { Injectable } from '@nestjs/common';
import type { Channel } from '../generated/prisma/client.js';
import { LazadaMarketplace } from './lazada/lazada-marketplace.js';
import { Marketplaces, type MarketplaceAdapter } from './marketplace.js';
import { ShopeeMarketplace } from './shopee/shopee-marketplace.js';

/** The marketplaces the system sells on. */
@Injectable()
export class PlatformMarketplaces extends Marketplaces {
  constructor(
    private readonly shopee: ShopeeMarketplace,
    private readonly lazada: LazadaMarketplace,
  ) {
    super();
  }

  adapterFor(channel: Channel): MarketplaceAdapter {
    if (channel === 'SHOPEE') return this.shopee;
    if (channel === 'LAZADA') return this.lazada;
    throw new Error('The website is not a marketplace');
  }
}
