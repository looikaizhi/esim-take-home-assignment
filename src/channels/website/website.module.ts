import { Module } from '@nestjs/common';
import { OrdersModule } from '../../orders/orders.module.js';
import { RefundsModule } from '../../refunds/refunds.module.js';
import { OrderPageController } from './order-page.controller.js';
import { OrderRefundsController } from './order-refunds.controller.js';
import { WebsiteKeyGuard } from './website-key.guard.js';
import { WebsiteListingsController } from './website-listings.controller.js';
import { WebsiteOrdersController } from './website-orders.controller.js';

@Module({
  imports: [OrdersModule, RefundsModule],
  controllers: [WebsiteListingsController, WebsiteOrdersController, OrderPageController, OrderRefundsController],
  providers: [WebsiteKeyGuard],
})
export class WebsiteModule {}
