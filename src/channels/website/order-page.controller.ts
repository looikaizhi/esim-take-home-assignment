import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import { planName } from '../../catalog/listing-text.js';
import { Database } from '../../shared/database.js';

/** The buyer's order page, opened with the random token from its address. */
@Controller('orders')
export class OrderPageController {
  constructor(private readonly database: Database) {}

  @Get(':pageToken')
  async show(@Param('pageToken') pageToken: string) {
    const order = await this.database.order.findUnique({
      where: { pageToken },
      include: { items: { include: { units: { orderBy: { seq: 'asc' } } }, orderBy: { externalItemId: 'asc' } } },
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
    // "Card 1 of 3" counts the cards of the same SKU across the order.
    const totals = new Map<string, number>();
    for (const item of order.items) totals.set(item.sellerSku, (totals.get(item.sellerSku) ?? 0) + item.quantity);
    const counted = new Map<string, number>();

    return {
      orderId: order.externalOrderId,
      cards: order.items.flatMap((item) => {
        const product = item.productCode ? products.get(item.productCode) : undefined;
        return item.units.map((card) => {
          const number = (counted.get(item.sellerSku) ?? 0) + 1;
          counted.set(item.sellerSku, number);
          const shown = {
            card: `Card ${number} of ${totals.get(item.sellerSku)}`,
            plan: product ? planName(product) : 'Unknown plan',
          };
          // Only a delivered card shows its QR code.
          if (card.status !== 'DELIVERED') return { ...shown, status: 'preparing' };
          return {
            ...shown,
            status: 'ready',
            iccid: card.iccid,
            lpa: card.lpa,
            latestActivationAt: card.latestActivationAt?.toISOString() ?? null,
          };
        });
      }),
    };
  }
}
