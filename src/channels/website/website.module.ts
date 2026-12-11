import { Module } from '@nestjs/common';
import { OrdersModule } from '../../orders/orders.module.js';
import { OrderPageController } from './order-page.controller.js';
import { WebsiteKeyGuard } from './website-key.guard.js';
import { WebsiteListingsController } from './website-listings.controller.js';
import { WebsiteOrdersController } from './website-orders.controller.js';

@Module({
  imports: [OrdersModule],
  controllers: [WebsiteListingsController, WebsiteOrdersController, OrderPageController],
  providers: [WebsiteKeyGuard],
})
export class WebsiteModule {}
