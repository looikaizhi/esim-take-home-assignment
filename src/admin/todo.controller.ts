import { Body, Controller, Get, HttpCode, HttpException, HttpStatus, Logger, Param, Post, UseFilters, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { MarketplaceOrders } from '../channels/marketplace-orders.js';
import { PricingAdmin } from '../pricing/pricing-admin.js';
import { Clock } from '../shared/clock.js';
import { Database } from '../shared/database.js';
import { parseBody } from '../shared/parse-body.js';
import { AdminGuard } from './admin.guard.js';
import type { TodoEntry } from './api.js';
import { RefusedFilter } from './refused.filter.js';
import { TodoList } from './todo-list.js';

const price = z.object({ priceMyr: z.string() });

/** The to-do list, and the remedies that belong to no other page. */
@Controller('admin/api')
@UseGuards(AdminGuard)
@UseFilters(RefusedFilter)
export class TodoController {
  private readonly logger = new Logger(TodoController.name);

  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly todo: TodoList,
    private readonly pricing: PricingAdmin,
    private readonly marketplaces: MarketplaceOrders,
  ) {}

  @Get('todo')
  list(): Promise<TodoEntry[]> {
    return this.todo.list();
  }

  @Post('variations/:id/approve-price')
  @HttpCode(204)
  approvePrice(@Param('id') id: string): Promise<void> {
    return this.pricing.approve(id);
  }

  @Post('listings/:id/publish')
  @HttpCode(204)
  publish(@Param('id') id: string): Promise<void> {
    return this.pricing.publish(id);
  }

  @Post('variations/:id/price')
  @HttpCode(204)
  setPrice(@Param('id') id: string, @Body() body: unknown): Promise<void> {
    return this.pricing.setOverride(id, parseBody(price, body).priceMyr);
  }

  /** Handles a message that kept failing once more, from the start. */
  @Post('events/:id/retry')
  @HttpCode(204)
  async retryEvent(@Param('id') id: string): Promise<void> {
    await this.database.inboundEvent.update({
      where: { id, processedAt: null },
      data: { tries: 0, nextRunAt: this.clock.now() },
    });
  }

  /** Gives up on a message: there is nothing to handle in it. */
  @Post('events/:id/ignore')
  @HttpCode(204)
  async ignoreEvent(@Param('id') id: string): Promise<void> {
    await this.database.inboundEvent.update({
      where: { id, processedAt: null },
      data: { processedAt: this.clock.now(), nextRunAt: null },
    });
  }

  @Post('shops/:id/poll')
  @HttpCode(204)
  async poll(@Param('id') id: string): Promise<void> {
    const shop = await this.database.shop.findUniqueOrThrow({ where: { id } });
    try {
      await this.marketplaces.poll(shop);
    } catch (error) {
      // Only its name: a platform's error can carry a token or a buyer's details.
      this.logger.error(`Polling shop ${shop.code} failed (${error instanceof Error ? error.name : 'unknown'})`);
      throw new HttpException(`${shop.name} still cannot be reached`, HttpStatus.BAD_GATEWAY);
    }
  }
}
