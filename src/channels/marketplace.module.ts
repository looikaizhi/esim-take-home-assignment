import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders/orders.module.js';
import { RefundsModule } from '../refunds/refunds.module.js';
import { PlatformMarketplaces } from './platform-marketplaces.js';
import { ShopeeApi } from './shopee/shopee-api.js';
import { ShopeePushController } from './shopee/shopee-push.controller.js';
import { ShopeeMarketplace } from './shopee/shopee-marketplace.js';
import { ShopeeTokens } from './shopee/shopee-tokens.js';
import { Marketplaces } from './marketplace.js';
import { MarketplaceEventsJob, MarketplaceOrders, MarketplacePollJob } from './marketplace-orders.js';

@Module({
  imports: [OrdersModule, RefundsModule],
  controllers: [ShopeePushController],
  providers: [
    { provide: Marketplaces, useClass: PlatformMarketplaces },
    ShopeeApi,
    ShopeeTokens,
    ShopeeMarketplace,
    MarketplaceOrders,
    MarketplacePollJob,
    MarketplaceEventsJob,
  ],
  exports: [Marketplaces, MarketplaceOrders, ShopeeTokens],
})
export class MarketplaceModule {}
