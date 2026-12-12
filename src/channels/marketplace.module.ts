import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders/orders.module.js';
import { RefundsModule } from '../refunds/refunds.module.js';
import { LazadaApi } from './lazada/lazada-api.js';
import { LazadaMarketplace } from './lazada/lazada-marketplace.js';
import { LazadaPushController } from './lazada/lazada-push.controller.js';
import { LazadaTokens } from './lazada/lazada-tokens.js';
import { PlatformMarketplaces } from './platform-marketplaces.js';
import { ShopTokens } from './shop-tokens.js';
import { ShopeeApi } from './shopee/shopee-api.js';
import { ShopeePushController } from './shopee/shopee-push.controller.js';
import { ShopeeMarketplace } from './shopee/shopee-marketplace.js';
import { ShopeeTokens } from './shopee/shopee-tokens.js';
import { Marketplaces } from './marketplace.js';
import { MarketplaceEventsJob, MarketplaceOrders, MarketplacePollJob } from './marketplace-orders.js';

@Module({
  imports: [OrdersModule, RefundsModule],
  controllers: [ShopeePushController, LazadaPushController],
  providers: [
    { provide: Marketplaces, useClass: PlatformMarketplaces },
    ShopTokens,
    ShopeeApi,
    ShopeeTokens,
    ShopeeMarketplace,
    LazadaApi,
    LazadaTokens,
    LazadaMarketplace,
    MarketplaceOrders,
    MarketplacePollJob,
    MarketplaceEventsJob,
  ],
  exports: [Marketplaces, MarketplaceOrders, ShopeeTokens, LazadaTokens],
})
export class MarketplaceModule {}
