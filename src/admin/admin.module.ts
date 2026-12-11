import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module.js';
import { MarketplaceModule } from '../channels/marketplace.module.js';
import { FinanceModule } from '../finance/finance.module.js';
import { FulfilmentModule } from '../fulfilment/fulfilment.module.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { RefundsModule } from '../refunds/refunds.module.js';
import { AdminGuard } from './admin.guard.js';
import { AdminSessions } from './admin-sessions.js';
import { AdminListingsController } from './listings.controller.js';
import { AdminOrdersController } from './orders.controller.js';
import { AdminRefundsController } from './refunds.controller.js';
import { AdminReportController } from './report.controller.js';
import { ShopAuthorizationController } from './shop-authorization.controller.js';
import { SessionController } from './session.controller.js';
import { TodoController } from './todo.controller.js';
import { TodoList } from './todo-list.js';

@Module({
  imports: [FulfilmentModule, RefundsModule, PricingModule, MarketplaceModule, CatalogModule, FinanceModule],
  controllers: [SessionController, AdminOrdersController, AdminRefundsController, AdminListingsController, AdminReportController, TodoController, ShopAuthorizationController],
  providers: [AdminSessions, AdminGuard, TodoList],
})
export class AdminModule {}
