import { Body, Controller, Get, HttpCode, Param, Post, Query, UseFilters, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ChannelRefunds } from '../refunds/channel-refunds.js';
import { ProviderRefunds } from '../refunds/provider-refunds.js';
import { USAGES } from '../provider/usage.js';
import { Refunds, type ReviewedCard } from '../refunds/refunds.js';
import { Database } from '../shared/database.js';
import { parseBody } from '../shared/parse-body.js';
import { AdminGuard } from './admin.guard.js';
import type { ProviderRefundDetail, RefundDetail, RefundList } from './api.js';
import { providerRefundDetails } from './provider-refund-views.js';
import { refundData, refundDetails, waitingForAdmin } from './refund-views.js';
import { RefusedFilter } from './refused.filter.js';

const PAGE_SIZE = 20;

const listQuery = z.object({
  show: z.enum(['waiting', 'all']).default('waiting'),
  page: z.coerce.number().int().min(1).default(1),
});
const decision = z.object({
  amounts: z.record(z.string(), z.string()).default({}),
  /** Whether each card was used, as the admin saw it. */
  seen: z.record(z.string(), z.enum(USAGES)),
});
const choice = z.object({ cards: z.array(z.string().min(1)).min(1) });
const credited = z.object({ usd: z.string() });

/** Refunds, and the provider's money back for them. */
@Controller('admin/api')
@UseGuards(AdminGuard)
@UseFilters(RefusedFilter)
export class AdminRefundsController {
  constructor(
    private readonly database: Database,
    private readonly refunds: Refunds,
    private readonly channelRefunds: ChannelRefunds,
    private readonly providerRefunds: ProviderRefunds,
  ) {}

  /** The newest first: those that need somebody, or all. */
  @Get('refunds')
  async list(@Query() query: unknown): Promise<RefundList> {
    const { show, page } = parseBody(listQuery, query);
    const where = show === 'waiting' ? waitingForAdmin : {};
    const refunds = await this.database.refundCase.findMany({
      where,
      include: refundData,
      orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    });
    return {
      refunds: await refundDetails(this.database, refunds),
      total: await this.database.refundCase.count({ where }),
    };
  }

  @Get('refunds/:id')
  async show(@Param('id') id: string): Promise<RefundDetail> {
    const refund = await this.database.refundCase.findUniqueOrThrow({ where: { id }, include: refundData });
    return (await refundDetails(this.database, [refund]))[0]!;
  }

  /** Whether its cards were used, as the provider says now, and what the buyer gets back by default. */
  @Get('refunds/:id/usage')
  async usage(@Param('id') id: string): Promise<ReviewedCard[]> {
    const { choices } = await this.show(id);
    return this.refunds.review(id, choices.map((card) => card.cardId));
  }

  @Post('refunds/:id/approve')
  @HttpCode(204)
  approve(@Param('id') id: string, @Body() body: unknown): Promise<void> {
    return this.refunds.approve(id, parseBody(decision, body));
  }

  @Post('refunds/:id/reject')
  @HttpCode(204)
  reject(@Param('id') id: string): Promise<void> {
    return this.refunds.reject(id);
  }

  /** Says which cards a Shopee or Lazada refund is for. */
  @Post('refunds/:id/confirm')
  @HttpCode(204)
  confirm(@Param('id') id: string, @Body() body: unknown): Promise<void> {
    return this.channelRefunds.confirm(id, parseBody(choice, body).cards);
  }

  @Get('provider-refunds')
  listProviderRefunds(): Promise<ProviderRefundDetail[]> {
    return providerRefundDetails(this.database, 'all');
  }

  /** The admin has asked the provider for the money. */
  @Post('provider-refunds/:id/requested')
  @HttpCode(204)
  requested(@Param('id') id: string): Promise<void> {
    return this.providerRefunds.markRequested(id);
  }

  @Post('provider-refunds/:id/amount')
  @HttpCode(204)
  record(@Param('id') id: string, @Body() body: unknown): Promise<void> {
    return this.providerRefunds.record(id, parseBody(credited, body).usd);
  }

  @Post('extra-esims/:id/requested')
  @HttpCode(204)
  extraRequested(@Param('id') id: string): Promise<void> {
    return this.providerRefunds.markExtraRequested(id);
  }

  @Post('extra-esims/:id/amount')
  @HttpCode(204)
  recordExtra(@Param('id') id: string, @Body() body: unknown): Promise<void> {
    return this.providerRefunds.recordExtra(id, parseBody(credited, body).usd);
  }
}
