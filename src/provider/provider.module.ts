import { Module } from '@nestjs/common';
import { ProviderGateway } from './provider-gateway.js';
import { ProviderWebhookController } from './provider-webhook.controller.js';
import { UnconnectedProvider } from './unconnected-provider.js';

@Module({
  controllers: [ProviderWebhookController],
  providers: [{ provide: ProviderGateway, useClass: UnconnectedProvider }],
  exports: [ProviderGateway],
})
export class ProviderModule {}
