import { Module } from '@nestjs/common';
import { ProviderModule } from '../provider/provider.module.js';
import { CardUsage } from './card-usage.js';
import { ChannelRefunds } from './channel-refunds.js';
import { ProviderRefunds } from './provider-refunds.js';
import { Refunds } from './refunds.js';
import { StoppedCardsJob } from './stopped-cards-job.js';

@Module({
  imports: [ProviderModule],
  providers: [CardUsage, Refunds, ChannelRefunds, ProviderRefunds, StoppedCardsJob],
  exports: [Refunds, ChannelRefunds, ProviderRefunds],
})
export class RefundsModule {}
