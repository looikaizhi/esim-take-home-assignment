import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders/orders.module.js';
import { RefundsModule } from '../refunds/refunds.module.js';
import { InMemoryMarketplaces } from './in-memory-marketplace.js';
import { Marketplaces } from './marketplace.js';
import { MarketplaceEventsJob, MarketplaceOrders, MarketplacePollJob } from './marketplace-orders.js';

@Module({
  imports: [OrdersModule, RefundsModule],
  providers: [
    { provide: Marketplaces, useClass: InMemoryMarketplaces },
    MarketplaceOrders,
    MarketplacePollJob,
    MarketplaceEventsJob,
  ],
  exports: [Marketplaces, MarketplaceOrders],
})
export class MarketplaceModule {}
