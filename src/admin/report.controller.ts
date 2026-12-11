import { Controller, Get, Query, UseFilters, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { destinationName } from '../catalog/listing-text.js';
import { Reports } from '../finance/reports.js';
import { parseBody } from '../shared/parse-body.js';
import { AdminGuard } from './admin.guard.js';
import type { ReportPage } from './api.js';
import { RefusedFilter } from './refused.filter.js';

const range = z.object({ from: z.string(), to: z.string() });

@Controller('admin/api')
@UseGuards(AdminGuard)
@UseFilters(RefusedFilter)
export class AdminReportController {
  constructor(private readonly reports: Reports) {}

  /** Profit and refund rate of the orders placed on these days, both included, such as 2026-01-31. */
  @Get('report')
  async show(@Query() query: unknown): Promise<ReportPage> {
    const { from, to } = parseBody(range, query);
    const { rows, total } = await this.reports.build(from, to);
    return { rows: rows.map((row) => ({ ...row, destination: row.destination && destinationName(row.destination) })), total };
  }
}
