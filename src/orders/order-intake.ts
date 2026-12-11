import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma, type Order, type OrderItem, type Shop } from '../generated/prisma/client.js';
import { Clock } from '../shared/clock.js';
import { Config } from '../shared/config.js';
import { Database } from '../shared/database.js';
import type { Decimal } from '../shared/money.js';

/** A paid order as a channel sends it, in our own words. */
export interface PaidOrder {
  externalOrderId: string;
  placedAt: Date;
  paidAt: Date;
  buyerPaidMyr: Decimal;
  items: { externalItemId: string; sku: string; quantity: number; unitPriceMyr: Decimal }[];
}

/** The same order id arrived again with different content. */
export class OrderConflict extends Error {}

@Injectable()
export class OrderIntake {
  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly config: Config,
  ) {}

  /**
   * Saves a paid order with one card per unit, each with its first purchase attempt and its
   * idempotency key, so that the key exists before the provider is ever called. A card whose SKU
   * we do not know is saved without an attempt: an admin picks its product. The same order sent
   * again returns the saved one.
   */
  async receive(shop: Shop, order: PaidOrder): Promise<Order> {
    const saved = await this.find(shop.id, order.externalOrderId);
    if (saved) return sameOrThrow(saved, order);
    try {
      return await this.save(shop, order);
    } catch (error) {
      const sentTwiceAtOnce = error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
      if (!sentTwiceAtOnce) throw error;
      return sameOrThrow((await this.find(shop.id, order.externalOrderId))!, order);
    }
  }

  private find(shopId: string, externalOrderId: string) {
    return this.database.order.findUnique({
      where: { shopId_externalOrderId: { shopId, externalOrderId } },
      include: { items: true },
    });
  }

  private save(shop: Shop, order: PaidOrder): Promise<Order> {
    return this.database.$transaction(async (tx) => {
      const variations = await tx.listingVariation.findMany({
        where: { sku: { in: order.items.map((item) => item.sku) }, listing: { shopId: shop.id } },
        include: { product: true },
      });
      const bySku = new Map(variations.map((variation) => [variation.sku, variation]));
      const now = this.clock.now();

      const saved = await tx.order.create({
        data: {
          shopId: shop.id,
          externalOrderId: order.externalOrderId,
          channelStatus: 'PAID',
          placedAt: order.placedAt,
          paidAt: order.paidAt,
          buyerPaidMyr: order.buyerPaidMyr,
          // Opens the buyer's order page. Random, so that knowing the order id is not enough.
          pageToken: shop.channel === 'WEBSITE' ? randomBytes(32).toString('base64url') : null,
          items: {
            create: order.items.map((item) => ({
              externalItemId: item.externalItemId,
              sellerSku: item.sku,
              listingVariationId: bySku.get(item.sku)?.id ?? null,
              productCode: bySku.get(item.sku)?.productCode ?? null,
              unitPriceMyr: item.unitPriceMyr,
              quantity: item.quantity,
            })),
          },
        },
        include: { items: true },
      });

      for (const item of saved.items) {
        const cards = await tx.esimUnit.createManyAndReturn({
          data: Array.from({ length: item.quantity }, (_, index) => ({ orderItemId: item.id, seq: index + 1 })),
        });
        const variation = bySku.get(item.sellerSku);
        if (!variation) continue;
        await tx.providerOrder.createMany({
          data: cards.map((card) => ({
            esimUnitId: card.id,
            activeUnitId: card.id,
            attemptNo: 1,
            channelOrderNo: `${card.id}-1`,
            productCode: variation.productCode,
            // The cost as we know it now, and the rate to convert it at.
            netPriceUsd: variation.product.netPriceUsd,
            fxRate: this.config.pricing.usdToMyr,
            nextRunAt: now,
          })),
        });
      }
      return saved;
    });
  }
}

function sameOrThrow(saved: Order & { items: OrderItem[] }, order: PaidOrder): Order {
  const savedShape = shape({
    placedAt: saved.placedAt,
    paidAt: saved.paidAt,
    paid: saved.buyerPaidMyr,
    items: saved.items.map((i) => [i.externalItemId, i.sellerSku, i.quantity, i.unitPriceMyr]),
  });
  const orderShape = shape({
    placedAt: order.placedAt,
    paidAt: order.paidAt,
    paid: order.buyerPaidMyr,
    items: order.items.map((i) => [i.externalItemId, i.sku, i.quantity, i.unitPriceMyr]),
  });
  if (savedShape !== orderShape) {
    throw new OrderConflict(`Order ${order.externalOrderId} was received before with different content`);
  }
  return saved;
}

function shape(order: {
  placedAt: Date;
  paidAt: Date | null;
  paid: Decimal | null;
  items: [string, string, number, Decimal][];
}): string {
  return JSON.stringify({
    placedAt: order.placedAt.toISOString(),
    paidAt: order.paidAt?.toISOString() ?? null,
    paid: order.paid?.toFixed(2) ?? null,
    items: order.items
      .map(([id, sku, quantity, price]) => [id, sku, quantity, price.toFixed(2)])
      .sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)),
  });
}
