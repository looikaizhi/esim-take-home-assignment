import { Module } from '@nestjs/common';
import { MarketplaceModule } from '../channels/marketplace.module.js';
import { Profits } from './profits.js';
import { Reports } from './reports.js';
import { SettlementJob } from './settlement-job.js';

@Module({
  imports: [MarketplaceModule],
  providers: [Profits, Reports, SettlementJob],
  exports: [Profits, Reports],
})
export class FinanceModule {}
