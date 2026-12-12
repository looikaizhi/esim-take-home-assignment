import { Injectable } from '@nestjs/common';
import { channelNames } from '../catalog/listing-text.js';
import { Marketplaces } from '../channels/marketplace.js';
import { ProductSyncJob } from '../catalog/product-sync.js';
import { isWaitingForAdmin } from '../fulfilment/purchase-admin.js';
import type { Prisma } from '../generated/prisma/client.js';
import { cardLabels } from '../orders/card-labels.js';
import { PricingIssues, type PricingIssue } from '../pricing/pricing-issues.js';
import { refusalOf, refusalReason } from '../provider/refusals.js';
import { IN_USE } from '../provider/usage.js';
import { active, noRefund } from '../refunds/card-refund.js';
import { Clock } from '../shared/clock.js';
import { Database } from '../shared/database.js';
import type { OrderRef, TodoEntry } from './api.js';
import { providerRefundDetails } from './provider-refund-views.js';
import { orderRef, waitingForAdmin } from './refund-views.js';

const MINUTE = 60_000;
/** What works by itself gets this long before it counts as stuck. */
const STUCK_AFTER = 30 * MINUTE;
/** The provider has this long to send an eSIM: a retry can wait half an hour before it is sent at all. */
const NO_ESIM_AFTER = 60 * MINUTE;
/** An authorization that ends within this long is something to do. */
const AUTHORIZATION_REMINDER = 7 * 24 * 60 * MINUTE;
/** Failures of one event before an admin hears of it. */
const FAILING_AFTER_TRIES = 3;

const URGENCY = ['buyer', 'money', 'other'];
const BLOCKING = ['QUEUED', 'PURCHASING', 'ISSUED', 'FAILED'];

const withOrder = {
  orderItem: { include: { order: { include: { shop: true, items: { include: { units: true } } } } } },
} satisfies Prisma.EsimUnitInclude;
type CardWithOrder = Prisma.EsimUnitGetPayload<{ include: typeof withOrder }>;

const labelOf = (card: CardWithOrder) => cardLabels(card.orderItem.order.items).get(card.id)!;
const about = (card: CardWithOrder): { order: OrderRef; since: string } => ({
  order: orderRef(card.orderItem.order),
  since: card.orderItem.order.placedAt.toISOString(),
});

/**
 * Everything that needs a person, worked out each time: an entry is gone once its cause is. Waiting buyers come first, then money at risk, then the rest; the oldest first in each.
 */
@Injectable()
export class TodoList {
  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly prices: PricingIssues,
    private readonly products: ProductSyncJob,
    private readonly marketplaces: Marketplaces,
  ) {}

  async list(): Promise<TodoEntry[]> {
    const entries = await Promise.all([
      this.failedPurchases(),
      this.unknownResults(),
      this.unknownSkus(),
      this.reviewNotes(),
      this.stuckOrders(),
      this.refunds(),
      this.usedAfterRefund(),
      this.providerRefunds(),
      this.priceIssues(),
      this.failingEvents(),
      this.shopsToConnect(),
      this.silentShops(),
      this.productSync(),
    ]);
    return entries
      .flat()
      .sort((a, b) => URGENCY.indexOf(a.urgency) - URGENCY.indexOf(b.urgency) || (a.since ?? '').localeCompare(b.since ?? ''));
  }

  private stuckSince(): Date {
    return new Date(this.clock.now().getTime() - STUCK_AFTER);
  }

  private async failedPurchases(): Promise<TodoEntry[]> {
    const cards = await this.database.esimUnit.findMany({
      where: { status: 'FAILED', ...noRefund },
      include: { ...withOrder, attempts: { orderBy: { attemptNo: 'desc' }, take: 1 } },
    });
    return cards.flatMap((card): TodoEntry[] => {
      const [attempt] = card.attempts;
      if (!attempt) return [];
      return [
        {
          id: `failed:${card.id}`,
          urgency: 'buyer',
          title: 'An eSIM could not be bought',
          detail: `${labelOf(card)}: ${refusalReason(attempt.failureCode)}`,
          ...about(card),
          action: {
            kind: 'purchase-failed',
            cardId: card.id,
            productCode: attempt.productCode,
            canRefund: card.orderItem.order.shop.channel === 'WEBSITE',
            lowBalance: refusalOf(attempt.failureCode) === 'low-balance',
          },
        },
      ];
    });
  }

  /** Purchases that may have happened: only a person can find out. */
  private async unknownResults(): Promise<TodoEntry[]> {
    const attempts = await this.database.providerOrder.findMany({
      where: {
        OR: [
          { status: 'PENDING', nextRunAt: null },
          { status: 'SUBMITTED', createdAt: { lte: new Date(this.clock.now().getTime() - NO_ESIM_AFTER) } },
        ],
      },
      include: { esimUnit: { include: withOrder } },
    });
    return attempts.flatMap((attempt): TodoEntry[] => {
      const card = attempt.esimUnit;
      // One that no card waits for can only cost us money.
      const urgency = attempt.activeUnitId ? 'buyer' : 'money';
      if (attempt.status === 'SUBMITTED') {
        return [
          {
            id: `no-esim:${attempt.id}`,
            urgency,
            title: 'The provider took an order, but sends no eSIM',
            detail: `${labelOf(card)}: ask the provider about order ${attempt.providerOrderNo}`,
            ...about(card),
            action: { kind: 'result-unknown', attemptId: attempt.id },
          },
        ];
      }
      if (!isWaitingForAdmin(attempt)) return [];
      return [
        {
          id: `unknown:${attempt.id}`,
          urgency,
          title: 'We do not know whether an eSIM was bought',
          detail: `${labelOf(card)}: check with the provider before anything is bought again`,
          ...about(card),
          action: { kind: 'result-unknown', attemptId: attempt.id },
        },
      ];
    });
  }

  private async unknownSkus(): Promise<TodoEntry[]> {
    const items = await this.database.orderItem.findMany({
      where: { productCode: null, units: { some: { status: 'QUEUED', ...noRefund } } },
      include: { order: { include: { shop: true } } },
    });
    return items.map((item) => ({
      id: `unknown-sku:${item.id}`,
      urgency: 'buyer',
      title: 'An order has a SKU we do not know',
      detail: `${item.quantity} x ${item.sellerSku}: nothing is bought until you pick the product`,
      order: orderRef(item.order),
      since: item.order.placedAt.toISOString(),
      action: { kind: 'pick-product', itemId: item.id },
    }));
  }

  private async reviewNotes(): Promise<TodoEntry[]> {
    const orders = await this.database.order.findMany({ where: { reviewNote: { not: null } }, include: { shop: true } });
    return orders.map((order) => ({
      id: `review:${order.id}`,
      urgency: 'buyer',
      title: 'An order needs a look',
      detail: order.reviewNote!,
      order: orderRef(order),
      since: order.placedAt.toISOString(),
      action: { kind: 'mark-reviewed', orderId: order.id },
    }));
  }

  /** Orders with an eSIM bought a while ago that are still not shipped. */
  private async stuckOrders(): Promise<TodoEntry[]> {
    const orders = await this.database.order.findMany({
      where: {
        shippedAt: null,
        items: { some: { units: { some: { status: { in: ['ISSUED', 'DELIVERED'] }, issuedAt: { lte: this.stuckSince() } } } } },
      },
      include: { shop: true, items: { include: { units: { include: { refundItems: { where: active } } } } } },
    });
    return orders.flatMap((order): TodoEntry[] => {
      const cards = order.items.flatMap((item) => item.units);
      const delivered = cards.filter((card) => card.status === 'DELIVERED').length;
      const blocking = cards.filter((card) => BLOCKING.includes(card.status));
      // Nothing is delivered, and what is bought waits for a refund: that has an entry of its own.
      const undelivered = blocking.filter((card) => card.status === 'ISSUED' && card.refundItems.length === 0);
      if (delivered === 0 && undelivered.length === 0) return [];
      const labels = cardLabels(order.items);
      const why = blocking.map((card) => {
        const state = card.refundItems.length > 0 ? 'has a refund open' : card.status === 'ISSUED' ? 'is not delivered' : `is ${card.status.toLowerCase()}`;
        return `${labels.get(card.id)} ${state}`;
      });
      return [
        {
          id: `stuck:${order.id}`,
          urgency: 'buyer',
          title: 'An order is not shipped yet',
          detail: `${delivered} of ${cards.length} eSIMs delivered. ${why.join(', ') || 'Marking it as shipped fails'}`,
          order: orderRef(order),
          since: order.placedAt.toISOString(),
          action: { kind: 'open-order', orderId: order.id },
        },
      ];
    });
  }

  private async refunds(): Promise<TodoEntry[]> {
    const refunds = await this.database.refundCase.findMany({
      where: waitingForAdmin,
      include: { order: { include: { shop: true } }, items: true },
    });
    return refunds.map((refund): TodoEntry => {
      const { channel } = refund.order.shop;
      const cards = `${refund.items.length} ${refund.items.length === 1 ? 'eSIM' : 'eSIMs'}`;
      const common = {
        id: `refund:${refund.id}`,
        order: orderRef(refund.order),
        since: refund.requestedAt.toISOString(),
        action: { kind: 'open-refund' as const, refundId: refund.id },
      };
      if (refund.status === 'APPROVED') {
        const detail = `${channelNames[channel]} refunded ${cards} and does not say which: until you do, none is stopped`;
        return { ...common, urgency: 'money', title: 'Say which eSIM was refunded', detail };
      }
      return channel === 'WEBSITE'
        ? { ...common, urgency: 'buyer', title: 'A refund waits for your decision', detail: cards }
        : {
            ...common,
            urgency: 'buyer',
            title: `A refund waits in ${channelNames[channel]}'s seller center`,
            detail: `${cards}: see here whether it was used, then decide there`,
          };
    });
  }

  private async usedAfterRefund(): Promise<TodoEntry[]> {
    const cards = await this.database.esimUnit.findMany({
      where: { status: 'REFUNDED', providerOrderStatus: IN_USE, terminatedAt: null },
      include: { ...withOrder, attempts: true },
    });
    return cards.map((card) => ({
      id: `in-use:${card.id}`,
      urgency: 'money',
      title: 'A refunded eSIM is in use',
      detail: `${labelOf(card)}: ${card.terminateError ?? 'We keep trying to stop it'}. Contact the provider`,
      ...about(card),
      action: {
        kind: 'contact-provider',
        providerOrderNo: card.attempts.find((attempt) => attempt.activeUnitId === card.id)?.providerOrderNo ?? null,
        iccid: card.iccid,
      },
    }));
  }

  private async providerRefunds(): Promise<TodoEntry[]> {
    const refunds = await providerRefundDetails(this.database, 'outstanding');
    return refunds.map((refund) => ({
        id: `provider-refund:${refund.id}`,
        urgency: 'money',
        title: refund.kind === 'extra' ? 'An eSIM was bought that no order needs' : 'The provider owes us for a refunded eSIM',
        detail: `${refund.label}: ${refund.state === 'waiting' ? "record the provider's answer" : `ask the provider for USD ${refund.costUsd} back`}`,
        order: refund.order,
        since: refund.placedAt,
        action: { kind: 'provider-refund', refund },
      }));
  }

  private async priceIssues(): Promise<TodoEntry[]> {
    const titles: Record<PricingIssue['kind'], string> = {
      'needs-approval': 'A price changes by more than 20%',
      paused: "A listing's prices would break its channel's limit",
      'push-error': 'A price or stock could not be published',
      'below-cost': 'A price is below cost after the fee',
    };
    // One entry for a listing and a kind of trouble, however many of its prices have it.
    const groups = new Map<string, PricingIssue[]>();
    for (const issue of await this.prices.list()) {
      const id = `price:${issue.kind}:${issue.listingId}`;
      groups.set(id, [...(groups.get(id) ?? []), issue]);
    }
    return [...groups].map(([id, issues]): TodoEntry => {
      const [first] = issues as [PricingIssue];
      const options = issues.flatMap((issue) => issue.options);
      const more = issues.length > 1 ? `, and ${issues.length - 1} more` : '';
      return {
        id,
        urgency: first.kind === 'push-error' ? 'other' : 'money',
        title: titles[first.kind],
        shopCode: first.shopCode,
        detail: `${first.sku ?? `${first.shopCode} ${first.listingCode}`}: ${first.detail}${more}`,
        order: null,
        since: null,
        action: {
          kind: 'price',
          listingId: first.listingId,
          // Several are to be looked at first, on the listing.
          approve: first.kind === 'needs-approval' && options.length === 1 ? options[0]! : null,
          publish: first.kind === 'push-error' ? first.listingId : null,
          options,
        },
      };
    });
  }

  private async failingEvents(): Promise<TodoEntry[]> {
    const events = await this.database.inboundEvent.findMany({
      where: { processedAt: null, tries: { gte: FAILING_AFTER_TRIES } },
    });
    return events.map((event) => ({
      id: `event:${event.id}`,
      urgency: 'other',
      title: 'A message we received cannot be handled',
      detail: `From ${event.source}, tried ${event.tries} times${event.nextRunAt ? '' : ' and given up'}. ${event.error ?? ''}`,
      order: null,
      since: event.receivedAt.toISOString(),
      action: { kind: 'retry-event', eventId: event.id },
    }));
  }

  /** Shops whose seller must authorize us, now or within 7 days. */
  private async shopsToConnect(): Promise<TodoEntry[]> {
    const shops = await this.database.shop.findMany({ where: { channel: { in: ['SHOPEE', 'LAZADA'] } }, include: { credential: true } });
    const soon = new Date(this.clock.now().getTime() + AUTHORIZATION_REMINDER);
    const entries: TodoEntry[] = [];
    for (const shop of shops) {
      const ends = shop.credential?.authExpiresAt;
      const connected = await this.marketplaces.adapterFor(shop.channel).isConnected(shop);
      if (connected && !(ends && ends <= soon)) continue;
      const ended = !connected || ends! <= this.clock.now();
      entries.push({
        id: `authorize:${shop.id}`,
        shopCode: shop.code,
        urgency: ended ? 'buyer' : 'other',
        title: ended ? `A ${channelNames[shop.channel]} shop needs authorization` : `${channelNames[shop.channel]} authorization ends soon`,
        detail: ended
          ? `${shop.name}: no order is read, and no price sent, until its seller authorizes us`
          : `${shop.name}: until ${ends!.toISOString().slice(0, 10)}. Authorize it again before then`,
        order: null,
        since: null,
        action: { kind: 'authorize-shop', shopId: shop.id },
      });
    }
    return entries;
  }

  private async silentShops(): Promise<TodoEntry[]> {
    const all = await this.database.shop.findMany({ where: { channel: { in: ['SHOPEE', 'LAZADA'] } }, include: { credential: true } });
    const shops = [];
    for (const shop of all) {
      // Silent since its last poll, or, never polled, since it was authorized.
      const since = shop.lastPolledAt ?? shop.credential?.updatedAt;
      if (since && since > this.stuckSince()) continue;
      // One that needs authorization has an entry of its own.
      if (await this.marketplaces.adapterFor(shop.channel).isConnected(shop)) shops.push(shop);
    }
    return shops.map((shop) => ({
      id: `silent:${shop.id}`,
      shopCode: shop.code,
      urgency: 'other',
      title: 'A shop cannot be asked for its orders',
      detail: shop.name,
      order: null,
      since: shop.lastPolledAt?.toISOString() ?? null,
      action: { kind: 'poll-shop', shopId: shop.id },
    }));
  }

  private async productSync(): Promise<TodoEntry[]> {
    if (!this.products.failure) return [];
    return [
      {
        id: 'product-sync',
        urgency: 'money',
        title: "The provider's product list could not be taken over",
        detail: `${this.products.failure}. Prices, stock or new products may be missing. We try again every hour`,
        order: null,
        since: null,
        action: { kind: 'sync-products' },
      },
    ];
  }
}
