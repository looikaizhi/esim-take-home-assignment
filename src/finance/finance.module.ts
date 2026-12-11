import { Module } from '@nestjs/common';
import { MarketplaceModule } from '../channels/marketplace.module.js';
import { Profits } from './profits.js';
import { SettlementJob } from './settlement-job.js';

@Module({
  imports: [MarketplaceModule],
  providers: [Profits, SettlementJob],
  exports: [Profits],
})
export class FinanceModule {}
