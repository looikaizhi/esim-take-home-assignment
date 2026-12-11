import { Module } from '@nestjs/common';
import { MarketplaceModule } from '../channels/marketplace.module.js';
import { ProviderModule } from '../provider/provider.module.js';
import { DeliveryJob } from './delivery-job.js';
import { ProviderEventsJob } from './provider-events-job.js';
import { PurchaseAdmin } from './purchase-admin.js';
import { PurchaseJob } from './purchase-job.js';
import { Resend } from './resend.js';
import { PurchaseOutcomes } from './purchase-outcomes.js';

@Module({
  imports: [ProviderModule, MarketplaceModule],
  providers: [PurchaseOutcomes, PurchaseJob, ProviderEventsJob, DeliveryJob, PurchaseAdmin, Resend],
  exports: [PurchaseAdmin, Resend],
})
export class FulfilmentModule {}
