import { Module, type DynamicModule } from '@nestjs/common';
import { AppModule } from '../../src/app.module.js';
import { AdminGuard } from '../../src/admin/admin.guard.js';
import { AdminSessions } from '../../src/admin/admin-sessions.js';
import type { Config } from '../../src/shared/config.js';
import { StudioController } from './controller.js';
import { Simulator } from './provider.js';

/** Registered only by the local showcase entry point. */
@Module({})
export class StudioModule {
  static with(config: Config, simulator: Simulator): DynamicModule {
    return {
      module: StudioModule,
      imports: [AppModule.with(config)],
      controllers: [StudioController],
      providers: [AdminGuard, AdminSessions, { provide: Simulator, useValue: simulator }],
    };
  }
}
