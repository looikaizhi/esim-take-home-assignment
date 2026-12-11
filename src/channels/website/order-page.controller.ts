import { existsSync, readFileSync } from 'node:fs';
import { Controller, Get, NotFoundException, Param, Req, Res } from '@nestjs/common';
import { planNames } from '../../catalog/plan-names.js';
import { byItemId, cardLabels } from '../../orders/card-labels.js';
import type { EsimUnit, RefundCase, RefundItem } from '../../generated/prisma/client.js';
import { Database } from '../../shared/database.js';
import type { OrderPage, ShownCard } from './order-page-api.js';
import { shownRefund } from './order-refunds.controller.js';

/** The page itself: the same for every order, it reads the order from this same address. */
const PAGE = 'dist/admin-ui/order.html';
const NOT_BUILT = '<!doctype html><title>Your order</title><p>This page is not built yet: run <code>npm run build</code>.</p>';

interface HttpRequest {
  accepts(types: string[]): string | false;
}
interface HttpResponse {
  setHeader(name: string, value: string): void;
  type(type: string): void;
  send(body: string): void;
}

/**
 * The buyer's order page, opened with the random token from its address. Only a caller that asks
 * for JSON gets the order: anyone else, a browser or a link preview, gets the page, which then asks
 * for it. The token is the only key to the QR codes, so
 * neither answer is kept by a cache or passed on to another site.
 */
@Controller('orders')
export class OrderPageController {
  constructor(private readonly database: Database) {}

  @Get(':pageToken')
  async show(@Param('pageToken') pageToken: string, @Req() request: HttpRequest, @Res() response: HttpResponse) {
    response.setHeader('Vary', 'Accept');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Robots-Tag', 'noindex');
    if (request.accepts(['html', 'json']) !== 'json') {
      response.type('html');
      response.send(existsSync(PAGE) ? readFileSync(PAGE, 'utf8') : NOT_BUILT);
      return;
    }
    response.type('json');
    response.send(JSON.stringify(await this.order(pageToken)));
  }

  private async order(pageToken: string): Promise<OrderPage> {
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
        refundCases: { include: { items: true }, orderBy: [{ requestedAt: 'asc' }, { id: 'asc' }] },
      },
    });
    // A wrong token and a missing order get the same answer.
    if (!order) throw new NotFoundException();

    const plans = await planNames(this.database, order.items.map((item) => item.productCode));
    const labels = cardLabels(order.items);

    return {
      orderId: order.externalOrderId,
      cards: order.items.sort(byItemId).flatMap((item) => {
        return item.units.map((card): ShownCard => {
          const shown = {
            id: card.id,
            card: labels.get(card.id)!,
            plan: plans.get(item.productCode ?? '') ?? 'Unknown plan',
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
function shownStatus(card: EsimUnit & { refundItems: (RefundItem & { refundCase: RefundCase })[] }): ShownCard['status'] {
  const [refund] = card.refundItems;
  if (refund?.refundCase.status === 'REQUESTED') return 'refund requested';
  if (refund || card.status === 'CANCELLED' || card.status === 'REFUNDED') return 'refunded';
  return card.status === 'DELIVERED' ? 'ready' : 'preparing';
}
