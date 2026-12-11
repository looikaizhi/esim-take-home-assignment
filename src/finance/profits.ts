import { Injectable } from '@nestjs/common';
import { Config } from '../shared/config.js';
import { Database } from '../shared/database.js';
import { profitData, profitOf, type OrderProfit } from './order-profit.js';

@Injectable()
export class Profits {
  constructor(
    private readonly database: Database,
    private readonly config: Config,
  ) {}

  /** An order's profit, and where each amount of it comes from. null until it is paid. */
  async of(orderId: string): Promise<OrderProfit | null> {
    const order = await this.database.order.findUniqueOrThrow({ where: { id: orderId }, include: profitData });
    return profitOf(order, this.config.feeRates);
  }
}
