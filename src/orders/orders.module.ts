import { Module } from '@nestjs/common';
import { OrderIntake } from './order-intake.js';

@Module({ providers: [OrderIntake], exports: [OrderIntake] })
export class OrdersModule {}
