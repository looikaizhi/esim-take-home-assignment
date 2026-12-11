import { Module } from '@nestjs/common';
import { BuyerDetailsPurgeJob } from './buyer-details-purge-job.js';
import { OrderIntake } from './order-intake.js';

@Module({ providers: [OrderIntake, BuyerDetailsPurgeJob], exports: [OrderIntake] })
export class OrdersModule {}
