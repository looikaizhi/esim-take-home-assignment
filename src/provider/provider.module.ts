import { Module } from '@nestjs/common';
import { Config } from '../shared/config.js';
import { HttpProviderGateway } from './http-provider.js';
import { ProviderGateway } from './provider-gateway.js';
import { ProviderWebhookController } from './provider-webhook.controller.js';

@Module({
  controllers: [ProviderWebhookController],
  providers: [
    {
      provide: ProviderGateway,
      useFactory: (config: Config) => new HttpProviderGateway({ ...config.provider, timeoutMs: 10_000 }),
      inject: [Config],
    },
  ],
  exports: [ProviderGateway],
})
export class ProviderModule {}
