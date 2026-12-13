import { Body, Controller, Get, HttpCode, HttpException, HttpStatus, Param, Post, Query, UseFilters, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { planName } from '../catalog/listing-text.js';
import { profitData } from '../finance/order-profit.js';
import { PurchaseAdmin, PurchaseRefused } from '../fulfilment/purchase-admin.js';
import { Resend } from '../fulfilment/resend.js';
import { markReviewed } from '../orders/flag-for-review.js';
import { refundRequest } from '../refunds/refund-request.js';
import { Refunds } from '../refunds/refunds.js';
import { Config } from '../shared/config.js';
import { Database } from '../shared/database.js';
import { parseBody } from '../shared/parse-body.js';
import { AdminGuard } from './admin.guard.js';
import type { OrderDetail, OrderList, ProductOption } from './api.js';
import { orderDetail, orderSummary } from './order-views.js';
import { refundData, refundDetails } from './refund-views.js';
import { RefusedFilter } from './refused.filter.js';

const PAGE_SIZE = 20;

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  search: z.string().trim().default(''),
  channel: z.enum(['SHOPEE', 'LAZADA', 'WEBSITE']).optional(),
});
/** Prisma hands `contains` to LIKE as it is: escaped, `%`, `_` and `\` match only themselves. */
const likeLiteral = (text: string) => text.replace(/[\\%_]/g, '\\$&');
const retryRequest = z.object({ productCode: z.string().min(1).optional() });
const productChoice = z.object({ productCode: z.string().min(1) });

/** Orders, and what an admin does about their cards. */
@Controller('admin/api')
@UseGuards(AdminGuard)
@UseFilters(RefusedFilter)
export class AdminOrdersController {
  constructor(
    private readonly database: Database,
    private readonly config: Config,
    private readonly purchases: PurchaseAdmin,
    private readonly resend: Resend,
    private readonly refunds: Refunds,
  ) {}

  /** The newest first. Searches by the order's number on its channel. */
  @Get('orders')
  async list(@Query() query: unknown): Promise<OrderList> {
    const { page, search, channel } = parseBody(listQuery, query);
    const where = {
      externalOrderId: { contains: likeLiteral(search), mode: 'insensitive' as const },
      ...(channel ? { shop: { channel } } : {}),
    };
    const orders = await this.database.order.findMany({
      where,
      include: profitData,
      orderBy: [{ placedAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    });
    return {
      orders: orders.map((order) => orderSummary(order, this.config.feeRates)),
      total: await this.database.order.count({ where }),
    };
  }

  @Get('orders/:id')
  async show(@Param('id') id: string): Promise<OrderDetail> {
    const order = await this.database.order.findUniqueOrThrow({ where: { id }, include: profitData });
    const refunds = await this.database.refundCase.findMany({ where: { orderId: id }, include: refundData, orderBy: { requestedAt: 'asc' } });
    return orderDetail(this.database, order, await refundDetails(this.database, refunds), this.config.feeRates);
  }

  /** The admin has looked at what its note says. */
  @Post('orders/:id/reviewed')
  @HttpCode(204)
  async reviewed(@Param('id') id: string): Promise<void> {
    await markReviewed(this.database, id);
  }

  /** Opens a refund of a website order, for example because we cannot supply the eSIM. */
  @Post('orders/:id/refunds')
  @HttpCode(200)
  async openRefund(@Param('id') id: string, @Body() body: unknown): Promise<{ id: string }> {
    const { id: refundId } = await this.refunds.openByAdmin(id, parseBody(refundRequest, body));
    return { id: refundId };
  }

  @Post('cards/:id/resend')
  @HttpCode(204)
  resendCard(@Param('id') id: string): Promise<void> {
    return this.resend.card(id);
  }

  /** Buys a failed card again, as another product when one is given. */
  @Post('cards/:id/retry')
  @HttpCode(204)
  retry(@Param('id') id: string, @Body() body: unknown): Promise<void> {
    return this.purchases.retry(id, parseBody(retryRequest, body ?? {}).productCode);
  }

  @Post('cards/retry-after-top-up')
  @HttpCode(200)
  async retryAfterTopUp(): Promise<{ retried: number }> {
    return { retried: await this.purchases.retryAfterTopUp() };
  }

  @Post('items/:id/product')
  @HttpCode(204)
  pickProduct(@Param('id') id: string, @Body() body: unknown): Promise<void> {
    return this.purchases.pickProduct(id, parseBody(productChoice, body).productCode);
  }

  @Post('attempts/:id/look-up')
  @HttpCode(200)
  async lookUp(@Param('id') id: string): Promise<{ result: 'found' | 'not found' }> {
    try {
      return { result: await this.purchases.lookUpAgain(id) };
    } catch (error) {
      if (error instanceof PurchaseRefused) throw error;
      throw new HttpException('The provider cannot be asked right now', HttpStatus.BAD_GATEWAY);
    }
  }

  /** The admin has checked with the provider that it sold us nothing. */
  @Post('attempts/:id/not-bought')
  @HttpCode(204)
  notBought(@Param('id') id: string): Promise<void> {
    return this.purchases.confirmNotBought(id);
  }

  @Get('products')
  async products(): Promise<ProductOption[]> {
    const products = await this.database.providerProduct.findMany({
      where: { active: true },
      orderBy: [{ destination: 'asc' }, { productType: 'asc' }, { quotaGb: 'asc' }, { usageDays: 'asc' }],
    });
    return products.map((product) => ({
      productCode: product.productCode,
      plan: planName(product),
      netPriceUsd: product.netPriceUsd.toFixed(2),
    }));
  }
}
