import { Global, Module, type DynamicModule } from '@nestjs/common';
import { BackgroundLoop } from './background-loop.js';
import { Clock, SystemClock } from './clock.js';
import { Config } from './config.js';
import { Database } from './database.js';
import { Secrets } from './secrets.js';

@Global()
@Module({})
export class SharedModule {
  static with(config: Config): DynamicModule {
    const providers = [
      { provide: Config, useValue: config },
      { provide: Clock, useClass: SystemClock },
      Database,
      BackgroundLoop,
      Secrets,
    ];
    return { module: SharedModule, providers, exports: providers };
  }
}
