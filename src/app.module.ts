import { Module, type DynamicModule } from '@nestjs/common';
import { HealthController } from './health.controller.js';
import type { Config } from './shared/config.js';
import { SharedModule } from './shared/shared.module.js';

@Module({})
export class AppModule {
  static with(config: Config): DynamicModule {
    return {
      module: AppModule,
      imports: [SharedModule.with(config)],
      controllers: [HealthController],
    };
  }
}
