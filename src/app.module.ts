import { Module, type DynamicModule, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { AdminModule } from './admin/admin.module.js';
import { CatalogModule } from './catalog/catalog.module.js';
import { MarketplaceModule } from './channels/marketplace.module.js';
import { WebsiteModule } from './channels/website/website.module.js';
import { FinanceModule } from './finance/finance.module.js';
import { FulfilmentModule } from './fulfilment/fulfilment.module.js';
import { ProviderModule } from './provider/provider.module.js';
import { HealthController } from './health.controller.js';
import { PricingModule } from './pricing/pricing.module.js';
import { RefundsModule } from './refunds/refunds.module.js';
import type { Config } from './shared/config.js';
import { BusyFilter } from './shared/busy.filter.js';
import { RefuseNul } from './shared/refuse-nul.middleware.js';
import { securityHeaders } from './shared/security-headers.js';
import { SharedModule } from './shared/shared.module.js';

@Module({})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(securityHeaders, RefuseNul).forRoutes('{*path}');
  }

  static with(config: Config): DynamicModule {
    return {
      module: AppModule,
      imports: [SharedModule.with(config), ProviderModule, FulfilmentModule, RefundsModule, FinanceModule, MarketplaceModule, PricingModule, CatalogModule, WebsiteModule, AdminModule],
      controllers: [HealthController],
      providers: [{ provide: APP_FILTER, useClass: BusyFilter }],
    };
  }
}
