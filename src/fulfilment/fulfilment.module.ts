import { Module } from '@nestjs/common';
import { ProviderModule } from '../provider/provider.module.js';
import { DeliveryJob } from './delivery-job.js';
import { ProviderEventsJob } from './provider-events-job.js';
import { PurchaseJob } from './purchase-job.js';

@Module({
  imports: [ProviderModule],
  providers: [PurchaseJob, ProviderEventsJob, DeliveryJob],
})
export class FulfilmentModule {}
