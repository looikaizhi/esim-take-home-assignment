import { Body, ConflictException, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { OrderIntake } from '../../orders/order-intake.js';
import { Database } from '../../shared/database.js';
import { parseMoney } from '../../shared/money.js';
import { parseBody } from '../../shared/parse-body.js';
import { WebsiteKeyGuard } from './website-key.guard.js';
import { websiteShop } from './website-shop.js';
import { cardCount, MAX_CARDS_PER_ORDER, TOO_MANY_CARDS } from '../../orders/order-size.js';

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
        quantity: z.int().min(1).max(MAX_CARDS_PER_ORDER, TOO_MANY_CARDS),
        unitPriceMyr: money,
      }),
    )
    .min(1)
    .refine((items) => new Set(items.map((item) => item.itemId)).size === items.length, 'item ids must differ')
    .refine((items) => cardCount(items) <= MAX_CARDS_PER_ORDER, TOO_MANY_CARDS),
  buyer: z
    .object({
      id: z.string().min(1),
      name: z.string().min(1).nullish(),
      email: z.string().min(1).nullish(),
      phone: z.string().min(1).nullish(),
      region: z.string().min(1).nullish(),
    })
    .nullish(),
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
    const { orderId, placedAt, paidAt, totalPaidMyr, items, buyer } = parseBody(paidOrder, body);
    const { order, changedAfterPayment } = await this.intake.receive(await websiteShop(this.database), {
      externalOrderId: orderId,
      status: 'PAID', // the website calls us only once the buyer has paid
      channelStatus: 'PAID',
      placedAt,
      paidAt,
      buyerPaidMyr: totalPaidMyr,
      items: items.map((item) => ({
        externalItemId: item.itemId,
        sku: item.sku,
        quantity: item.quantity,
        unitPriceMyr: item.unitPriceMyr,
      })),
      buyer: buyer
        ? {
            id: buyer.id,
            name: buyer.name ?? null,
            email: buyer.email ?? null,
            phone: buyer.phone ?? null,
            region: buyer.region ?? null,
          }
        : null,
    });
    if (changedAfterPayment) throw new ConflictException(`Order ${orderId} was received before with different content`);
    return { orderId: order.externalOrderId, orderPage: `/orders/${order.pageToken}` };
  }
}
