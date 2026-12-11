import { BadRequestException, Body, ConflictException, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { OrderConflict, OrderIntake } from '../../orders/order-intake.js';
import { Database } from '../../shared/database.js';
import { parseMoney } from '../../shared/money.js';
import { WebsiteKeyGuard } from './website-key.guard.js';
import { websiteShop } from './website-shop.js';

const money = z.string().transform((text, context) => {
  try {
    const amount = parseMoney(text);
    if (amount.gte(0)) return amount;
    context.addIssue('must not be negative');
  } catch (error) {
    context.addIssue((error as Error).message);
  }
  return z.NEVER;
});

const time = z.iso.datetime({ offset: true }).transform((text) => new Date(text));

/** What our website's server sends once the buyer has paid. */
const paidOrder = z.object({
  orderId: z.string().min(1).max(64),
  placedAt: time,
  paidAt: time,
  totalPaidMyr: money,
  items: z
    .array(
      z.object({
        itemId: z.string().min(1).max(64),
        sku: z.string().min(1),
        quantity: z.int().min(1),
        unitPriceMyr: money,
      }),
    )
    .min(1)
    .refine((items) => new Set(items.map((item) => item.itemId)).size === items.length, 'item ids must differ'),
});

@Controller('website/orders')
@UseGuards(WebsiteKeyGuard)
export class WebsiteOrdersController {
  constructor(
    private readonly database: Database,
    private readonly intake: OrderIntake,
  ) {}

  /** Returns the address of the buyer's order page. The same order sent again gets the same answer. */
  @Post()
  @HttpCode(200)
  async place(@Body() body: unknown) {
    const parsed = paidOrder.safeParse(body);
    if (!parsed.success) throw new BadRequestException(z.prettifyError(parsed.error));
    const { orderId, placedAt, paidAt, totalPaidMyr, items } = parsed.data;
    try {
      const order = await this.intake.receive(await websiteShop(this.database), {
        externalOrderId: orderId,
        placedAt,
        paidAt,
        buyerPaidMyr: totalPaidMyr,
        items: items.map((item) => ({
          externalItemId: item.itemId,
          sku: item.sku,
          quantity: item.quantity,
          unitPriceMyr: item.unitPriceMyr,
        })),
      });
      return { orderId: order.externalOrderId, orderPage: `/orders/${order.pageToken}` };
    } catch (error) {
      if (error instanceof OrderConflict) throw new ConflictException(error.message);
      throw error;
    }
  }
}
