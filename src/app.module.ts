import { Module, type DynamicModule } from '@nestjs/common';
import { MarketplaceModule } from './channels/marketplace.module.js';
import { WebsiteModule } from './channels/website/website.module.js';
import { FulfilmentModule } from './fulfilment/fulfilment.module.js';
import { ProviderModule } from './provider/provider.module.js';
import { HealthController } from './health.controller.js';
import type { Config } from './shared/config.js';
import { SharedModule } from './shared/shared.module.js';

@Module({})
export class AppModule {
  static with(config: Config): DynamicModule {
    return {
      module: AppModule,
      imports: [SharedModule.with(config), ProviderModule, FulfilmentModule, MarketplaceModule, WebsiteModule],
      controllers: [HealthController],
    };
  }
}
