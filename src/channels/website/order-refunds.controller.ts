import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  HttpCode,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { RefundRefused } from '../../refunds/refund-refused.js';
import { Refunds, type RefundWithItems } from '../../refunds/refunds.js';
import { Database } from '../../shared/database.js';

const refundRequest = z.object({
  requestId: z.string().min(1).max(64),
  cards: z
    .array(z.string().min(1))
    .min(1)
    .refine((cards) => new Set(cards).size === cards.length, 'a card can be picked once'),
  reason: z.string().max(500).nullish(),
});

/** A refund as its buyer sees it. */
export function shownRefund(refund: RefundWithItems) {
  return {
    id: refund.id,
    status: refund.status.toLowerCase(),
    cards: refund.items.map((item) => item.esimUnitId).sort(),
  };
}

/** The buyer's refund requests, reached like their order page. */
@Controller('orders/:pageToken/refunds')
export class OrderRefundsController {
  constructor(
    private readonly database: Database,
    private readonly refunds: Refunds,
  ) {}

  /** Asks to refund the cards picked. The same request sent again gets the same answer. */
  @Post()
  @HttpCode(200)
  async ask(@Param('pageToken') pageToken: string, @Body() body: unknown) {
    const order = await this.database.order.findUnique({
      where: { pageToken },
      include: { items: { include: { units: { select: { id: true } } } } },
    });
    if (!order) throw new NotFoundException();
    const parsed = refundRequest.safeParse(body);
    if (!parsed.success) throw new BadRequestException(z.prettifyError(parsed.error));
    const own = order.items.flatMap((item) => item.units.map((card) => card.id));
    if (!parsed.data.cards.every((id) => own.includes(id))) throw new BadRequestException('No such card on this order');
    return shownRefund(await orConflict(this.refunds.request(order.id, parsed.data)));
  }

  /** Takes a request back, while it is not decided. */
  @Delete(':refundId')
  async withdraw(@Param('pageToken') pageToken: string, @Param('refundId') refundId: string) {
    const order = await this.database.order.findUnique({ where: { pageToken } });
    const refund = order && (await orConflict(this.refunds.withdraw(order.id, refundId)));
    if (!refund) throw new NotFoundException();
    return shownRefund(refund);
  }
}

async function orConflict<T>(refunding: Promise<T>): Promise<T> {
  try {
    return await refunding;
  } catch (error) {
    if (error instanceof RefundRefused) throw new ConflictException(error.message);
    throw error;
  }
}
