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
import { RefundRefused } from '../../refunds/refund-refused.js';
import { refundRequest } from '../../refunds/refund-request.js';
import { isBuyers, Refunds, type RefundWithItems } from '../../refunds/refunds.js';
import { Database } from '../../shared/database.js';
import type { ShownRefund } from './order-page-api.js';
import { parseBody } from '../../shared/parse-body.js';

/** A refund as its buyer sees it. */
export function shownRefund(refund: RefundWithItems): ShownRefund {
  return {
    id: refund.id,
    status: refund.status === 'APPROVED' ? 'approved' : refund.status === 'REJECTED' ? 'rejected' : 'requested',
    cards: refund.items.map((item) => item.esimUnitId).sort(),
    canWithdraw: refund.status === 'REQUESTED' && isBuyers(refund),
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
    const request = parseBody(refundRequest, body);
    const own = order.items.flatMap((item) => item.units.map((card) => card.id));
    if (!request.cards.every((id) => own.includes(id))) throw new BadRequestException('No such card on this order');
    return shownRefund(await orConflict(this.refunds.request(order.id, request)));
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
