import { Module } from '@nestjs/common';
import { MarketplaceModule } from '../channels/marketplace.module.js';
import { PricePublishJob } from './price-publish-job.js';
import { PricePublisher } from './price-publisher.js';
import { PricingAdmin } from './pricing-admin.js';
import { PricingIssues } from './pricing-issues.js';

@Module({
  imports: [MarketplaceModule],
  providers: [PricePublisher, PricePublishJob, PricingAdmin, PricingIssues],
  exports: [PricingAdmin, PricingIssues],
})
export class PricingModule {}
