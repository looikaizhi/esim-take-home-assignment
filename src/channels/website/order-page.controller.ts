import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import { planName } from '../../catalog/listing-text.js';
import { byItemId, cardLabels } from '../../orders/card-labels.js';
import type { EsimUnit, RefundCase, RefundItem } from '../../generated/prisma/client.js';
import { Database } from '../../shared/database.js';
import { shownRefund } from './order-refunds.controller.js';

/** The buyer's order page, opened with the random token from its address. */
@Controller('orders')
export class OrderPageController {
  constructor(private readonly database: Database) {}

  @Get(':pageToken')
  async show(@Param('pageToken') pageToken: string) {
    const order = await this.database.order.findUnique({
      where: { pageToken },
      include: {
        items: {
          include: {
            units: {
              // The refund a card has now, if any.
              include: { refundItems: { where: { activeUnitId: { not: null } }, include: { refundCase: true } } },
              orderBy: { seq: 'asc' },
            },
          },
        },
        refundCases: { include: { items: true }, orderBy: { requestedAt: 'asc' } },
      },
    });
    // A wrong token and a missing order get the same answer.
    if (!order) throw new NotFoundException();

    const codes = order.items.flatMap((item) => (item.productCode ? [item.productCode] : []));
    const products = new Map(
      (await this.database.providerProduct.findMany({ where: { productCode: { in: codes } } })).map((p) => [
        p.productCode,
        p,
      ]),
    );
    const labels = cardLabels(order.items);

    return {
      orderId: order.externalOrderId,
      cards: order.items.sort(byItemId).flatMap((item) => {
        const product = item.productCode ? products.get(item.productCode) : undefined;
        return item.units.map((card) => {
          const shown = {
            id: card.id,
            card: labels.get(card.id)!,
            plan: product ? planName(product) : 'Unknown plan',
          };
          const status = shownStatus(card);
          if (status !== 'ready') return { ...shown, status };
          return {
            ...shown,
            status,
            iccid: card.iccid,
            lpa: card.lpa,
            latestActivationAt: card.latestActivationAt?.toISOString() ?? null,
          };
        });
      }),
      refunds: order.refundCases.map(shownRefund),
    };
  }
}

/** Only a card that is ready shows its QR code: delivered, and neither held nor stopped. */
function shownStatus(card: EsimUnit & { refundItems: (RefundItem & { refundCase: RefundCase })[] }) {
  const [refund] = card.refundItems;
  if (refund?.refundCase.status === 'REQUESTED') return 'refund requested';
  if (refund || card.status === 'CANCELLED' || card.status === 'REFUNDED') return 'refunded';
  return card.status === 'DELIVERED' ? 'ready' : 'preparing';
}
