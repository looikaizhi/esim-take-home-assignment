import {
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  Post,
  UseFilters,
  UseGuards,
  type Type,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AdminGuard } from '../../src/admin/admin.guard.js';
import { RefusedFilter } from '../../src/admin/refused.filter.js';
import { SettlementJob } from '../../src/finance/settlement-job.js';
import { keptFromBuyer, keptData } from '../../src/refunds/paid-per-card.js';
import { profitData, profitOf } from '../../src/finance/order-profit.js';
import { DeliveryJob } from '../../src/fulfilment/delivery-job.js';
import { ProviderEventsJob } from '../../src/fulfilment/provider-events-job.js';
import { PurchaseJob } from '../../src/fulfilment/purchase-job.js';
import { PurchaseAdmin } from '../../src/fulfilment/purchase-admin.js';
import { ChannelRefunds } from '../../src/refunds/channel-refunds.js';
import { noRefund } from '../../src/refunds/card-refund.js';
import { Decimal } from '../../src/shared/money.js';
import { Markets, type Market, type PaidOrder } from './markets.js';
import { ProviderRefunds } from '../../src/refunds/provider-refunds.js';
import { Refunds } from '../../src/refunds/refunds.js';
import { StoppedCardsJob } from '../../src/refunds/stopped-cards-job.js';
import { Config } from '../../src/shared/config.js';
import { Database } from '../../src/shared/database.js';
import { parseBody } from '../../src/shared/parse-body.js';
import { Simulator, rule, phone } from './provider.js';

const amount = z.string().regex(/^\d{1,10}(\.\d{1,2})?$/);
const line = z.object({ sku: z.string().min(1), qty: z.int().min(1).max(10), price: amount });
const checkout = z.object({
  type: z.literal('checkout'),
  shop: z.enum(['WEB', 'SP1', 'SP2', 'LZ1']),
  request: z.uuid(),
  lines: z
    .array(line)
    .min(1)
    .max(100)
    .refine((lines) => new Set(lines.map((l) => l.sku)).size === lines.length),
});
const action = z.discriminatedUnion('type', [
  z.object({ type: z.literal('reset') }),
  z.object({ type: z.literal('queue'), rules: z.array(rule).max(50) }),
  checkout,
  z.object({ type: z.literal('settle'), order: z.string(), fee: amount }),
  z.object({ type: z.literal('pay'), sku: z.string(), qty: z.int().min(1).max(10), request: z.uuid(), price: amount }),
  z.object({ type: z.literal('replay'), order: z.string() }),
  phone,
  z.object({ type: z.literal('card'), id: z.string(), action: z.enum(['request', 'withdraw', 'reject', 'retry', 'advance']) }),
  z.object({
    type: z.literal('approve'),
    id: z.string(),
    refund: z.string(),
    seen: z.enum(['used', 'unused', 'unclear']),
    amount: amount.optional(),
  }),
  z.object({ type: z.literal('credit'), id: z.string(), amount }),
]);
export type Action = z.input<typeof action>;
@Controller('admin/api/studio')
@UseGuards(AdminGuard)
@UseFilters(RefusedFilter)
export class StudioController {
  private runId = randomUUID();
  private readonly orders = new Map<
    string,
    { shop: Market | 'WEB'; body: PaidOrder; internal: string; page: string; submissions: number }
  >();
  private busy = false;
  constructor(
    private db: Database,
    private config: Config,
    private app: ModuleRef,
    private sim: Simulator,
    private markets: Markets,
  ) {}
  private service<T>(type: Type<T>): T {
    return this.app.get(type, { strict: false });
  }

  @Get('catalogue')
  async catalogue() {
    const rows = await this.db.providerProduct.findMany({
      where: { active: true },
      orderBy: { productCode: 'asc' },
      include: { variations: { include: { listing: { include: { shop: true } } } } },
    });
    return rows.map((p) => ({
      code: p.productCode,
      country: p.destination,
      daily: p.productType === 'DAILY_PACK',
      gb: p.quotaGb,
      days: p.usageDays,
      validity: p.validityDays,
      rule: String((p.raw as { ruleDesc?: string }).ruleDesc ?? ''),
      usd: p.netPriceUsd.toFixed(2),
      variations: p.variations.map((v) => ({
        shop: v.listing.shop.code,
        listing: v.listing.code,
        title: v.listing.title,
        sku: v.sku,
        listed: v.publishedInStock,
        price: v.publishedPriceMyr?.toFixed(2) ?? null,
      })),
    }));
  }

  @Get('state')
  async state() {
    const orders = [...this.orders.values()].reverse().map(({ shop, body, internal }) => ({
      internal,
      shop,
      id: body.orderId,
      sku: body.items[0]!.sku,
      count: body.items.reduce((n, l) => n + l.quantity, 0),
      amount: body.totalPaidMyr,
      at: body.paidAt,
      lines: body.items.length,
    }));
    const { queue, cards, events } = this.sim;
    return {
      runId: this.runId,
      orders,
      queue,
      cards,
      events,
      markup: this.config.pricing.markup.toString(),
      fx: this.config.pricing.usdToMyr.toString(),
    };
  }

  @Get('orders/:id/chat')
  @Header('Cache-Control', 'no-store')
  async chat(@Param('id') id: string) {
    const saved = this.orders.get(id);
    if (!saved || saved.shop === 'WEB') throw new NotFoundException();
    // Only the local buyer view can request chat codes, never the order summary or event log.
    const cards = await this.db.esimUnit.findMany({
      where: {
        status: 'DELIVERED',
        deliveredAt: { not: null },
        ...noRefund,
        orderItem: { order: { externalOrderId: id, shop: { code: saved.shop } } },
      },
      select: { id: true, lpa: true },
    });
    return cards.map((c) => ({ ...c, status: 'ready' as const }));
  }

  @Get('orders/:id')
  async detail(@Param('id') id: string) {
    const saved = this.orders.get(id);
    if (!saved) throw new NotFoundException('Order is outside this run.');
    const order = await this.db.order.findFirstOrThrow({
      where: { externalOrderId: id, shop: { code: saved.shop } },
      include: profitData,
    });
    const units = order.items
      .sort((a, b) => a.externalItemId.localeCompare(b.externalItemId, undefined, { numeric: true }))
      .flatMap((item) => item.units.sort((a, b) => a.seq - b.seq).map((c) => ({ c, item })));
    const cards = units.map(({ c, item }, index) => {
      const attempt = c.attempts.find((a) => a.activeUnitId === c.id) ?? c.attempts.at(-1);
      const refund = c.refundItems[0];
      return {
        id: c.id,
        seq: index + 1,
        sku: item.sellerSku,
        unit: item.unitPriceMyr.toFixed(2),
        iccid: c.iccid,
        status: c.status,
        delivery: c.deliveredAt?.toISOString(),
        terminationError: c.terminateError,
        service: c.providerOrderStatus,
        profile: c.profileState,
        keys: c.attempts.map((a) => a.idempotencyKey),
        attempt: attempt && {
          key: attempt.idempotencyKey,
          channel: attempt.channelOrderNo,
          number: attempt.attemptNo,
          status: attempt.status,
          error: attempt.failureCode,
          due: attempt.nextRunAt?.toISOString(),
        },
        refund: refund && {
          id: refund.refundCaseId,
          status: refund.refundCase.status,
          amount: refund.buyerRefundMyr?.toFixed(2),
          credit: refund.providerRefundUsd?.toFixed(2),
        },
      };
    });
    const keys = new Set(cards.flatMap((c) => c.keys));
    const calls = this.sim.fake.createCalls.filter((c) => keys.has(c.idempotencyKey)).length;
    const traces = this.sim.events.filter((e) => keys.has(e.key) && e.hash);
    const savedEvents = await this.db.inboundEvent.findMany({
      where: { source: 'PROVIDER', dedupKey: { in: traces.map((e) => e.hash!) } },
      select: { dedupKey: true, processedAt: true },
    });
    const seen = new Set<string>();
    const receipts = traces
      .slice()
      .reverse()
      .map((e) => {
        const row = savedEvents.find((r) => r.dedupKey === e.hash);
        const status = !row ? 'Not received' : seen.has(e.hash!) ? 'Exact duplicate' : row.processedAt ? 'Processed' : 'Pending';
        if (row) seen.add(e.hash!);
        return { ...e, status };
      })
      .reverse();
    return {
      id,
      internal: order.id,
      shop: saved.shop,
      items: saved.body.items,
      page: saved.page,
      submissions: saved.submissions,
      settled: !!order.settledAt,
      kept: keptFromBuyer(order).toFixed(2),
      cards,
      calls,
      receipts,
      amount: saved.body.totalPaidMyr,
      profit: profitOf(order, this.config.feeRates),
      costs: order.financeEntries.filter((e) => e.source === 'PROVIDER_COST').length,
    };
  }

  /** The website key never leaves the server. Replays submit the identical paid order. */
  private async submit(shop: 'WEB' | Market, body: PaidOrder) {
    let page = '';
    if (shop === 'WEB') {
      const response = await fetch(this.config.publicUrl + '/website/orders', {
        method: 'POST',
        headers: { 'x-api-key': this.config.websiteApiKey, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new ConflictException('Website order failed (HTTP ' + response.status + ').');
      page = ((await response.json()) as { orderPage: string }).orderPage;
    } else await this.markets.place(shop, body);
    const { id: internal } = await this.db.order.findFirstOrThrow({
      where: { externalOrderId: body.orderId, shop: { code: shop } },
      select: { id: true },
    });
    this.orders.set(body.orderId, { shop, body, page, internal, submissions: 1 + (this.orders.get(body.orderId)?.submissions ?? 0) });
    return body.orderId;
  }

  private async pay({ shop, request, lines }: z.infer<typeof checkout>) {
    const orderId = (shop === 'WEB' ? 'W' : shop + '-') + request.toUpperCase();
    const saved = this.orders.get(orderId);
    if (saved) {
      if (
        lines.length !== saved.body.items.length ||
        lines.some(({ qty, sku, price }, i) => {
          const item = saved.body.items[i]!;
          return item.quantity !== qty || item.sku !== sku || item.unitPriceMyr !== price;
        })
      )
        throw new ConflictException('Checkout details changed.');
      return this.submit(shop, saved.body);
    }
    const rows = await this.db.listingVariation.findMany({
      where: {
        sku: { in: lines.map((l) => l.sku) },
        listing: { shop: { code: shop } },
        publishedInStock: true,
        product: { active: true },
      },
    });
    let total = new Decimal(0);
    const items = lines.map(({ sku, qty, price }, i) => {
      const published = rows.find((r) => r.sku === sku)?.publishedPriceMyr;
      if (!published || !published.eq(price)) throw new ConflictException('Plan or price changed. Refresh the plan before checkout.');
      total = total.plus(published.times(qty));
      return { itemId: String(i + 1), quantity: qty, sku, unitPriceMyr: published.toFixed(2) };
    });
    const time = new Date().toISOString();
    return this.submit(shop, { orderId, placedAt: time, paidAt: time, totalPaidMyr: total.toFixed(2), items });
  }

  private async apply(input: Action) {
    switch (input.type) {
      case 'reset':
        this.runId = randomUUID();
        this.orders.clear();
        this.sim.reset();
        return;
      case 'queue':
        this.sim.queue = input.rules;
        return;
      case 'pay':
        return this.pay({ type: 'checkout', shop: 'WEB', request: input.request, lines: [input] });
      case 'checkout':
        return this.pay(input);
      case 'settle': {
        const saved = this.orders.get(input.order);
        if (!saved || saved.shop === 'WEB') throw new NotFoundException();
        const order = await this.db.order.findUniqueOrThrow({ where: { id: saved.internal }, include: keptData });
        const kept = keptFromBuyer(order),
          fee = new Decimal(input.fee);
        if (fee.gt(kept)) throw new ConflictException('Fee exceeds the amount kept after refunds.');
        if (order.settledAt || order.items.some((i) => i.units.some((u) => !u.deliveredAt)))
          throw new ConflictException('Only delivered, unsettled marketplace orders can be settled.');
        await this.markets.settle(saved.shop, input.order, kept, fee);
        await this.service(SettlementJob).readOrder(order.id);
        return;
      }
      case 'replay': {
        const order = this.orders.get(input.order);
        if (!order) throw new NotFoundException();
        return this.submit(order.shop, order.body);
      }
      case 'phone': {
        const card = this.sim.cards.find((c) => c.iccid === input.iccid);
        if (!card) throw new NotFoundException();
        const p = await this.db.providerProduct.findUniqueOrThrow({ where: { productCode: card.productCode } });
        await this.sim.update(input, p.quotaGb ?? Infinity, p.productType === 'DAILY_PACK');
        return;
      }
    }
    const card = await this.db.esimUnit.findFirstOrThrow({
      where: { id: input.id, orderItem: { order: { externalOrderId: { in: [...this.orders.keys()] } } } },
      include: {
        orderItem: { include: { order: { include: { shop: true } } } },
        refundItems: { where: { activeUnitId: input.id }, include: { refundCase: true } },
      },
    });
    const refunds = this.service(Refunds);
    const item = card.refundItems[0];
    const order = card.orderItem.order;
    const shop = this.orders.get(order.externalOrderId)?.shop;
    if (!shop || order.shop.code !== shop) throw new NotFoundException();
    if (
      shop !== 'WEB' &&
      (input.type === 'approve' || (input.type === 'card' && input.action !== 'retry' && input.action !== 'advance'))
    ) {
      if (input.type === 'card' && input.action === 'request') {
        if (item) throw new ConflictException('This card already has a request.');
        const key = await this.markets.refund(shop, order.externalOrderId, card.orderItem, 'request');
        const opened = await this.db.refundCase.findUniqueOrThrow({
          where: { orderId_externalRefundId: { orderId: order.id, externalRefundId: key } },
        });
        // The local seller confirms which unit the buyer selected when a SKU has multiple cards.
        await this.service(ChannelRefunds).confirm(opened.id, [card.id]);
      } else {
        if (!item || item.refundCase.status !== 'REQUESTED' || (input.type === 'approve' && input.refund !== item.refundCaseId))
          throw new ConflictException('Refund changed. Review it again.');
        await this.markets.refund(
          shop,
          order.externalOrderId,
          card.orderItem,
          input.type === 'approve' ? 'approve' : 'reject',
          item.refundCase.externalRefundId,
          input.type === 'approve' ? input.amount : undefined,
        );
      }
      return;
    }
    if (input.type === 'approve') {
      if (!item || input.refund !== item.refundCaseId) throw new ConflictException('Refund changed. Review it again.');
      await refunds.approve(item.refundCaseId, {
        seen: { [card.id]: input.seen },
        amounts: input.amount ? { [card.id]: input.amount } : {},
      });
    } else if (input.type === 'credit') {
      if (!item) throw new NotFoundException();
      await this.service(ProviderRefunds).record(item.id, input.amount);
    } else
      switch (input.action) {
        case 'retry':
          await this.service(PurchaseAdmin).retry(card.id);
          break;
        case 'advance':
          // Bring only the selected scheduled job forward. Its normal retry/lookup logic stays intact.
          await this.db.providerOrder.updateMany({
            where: { activeUnitId: card.id, nextRunAt: { not: null }, status: { in: ['SUBMITTED', 'PENDING'] } },
            data: { nextRunAt: new Date() },
          });
          break;
        case 'request':
          await refunds.request(card.orderItem.orderId, { requestId: randomUUID(), cards: [card.id] });
          break;
        case 'withdraw':
          if (!item) throw new NotFoundException();
          await refunds.withdraw(card.orderItem.orderId, item.refundCaseId);
          break;
        case 'reject':
          if (!item) throw new NotFoundException();
          await refunds.reject(item.refundCaseId);
          break;
      }
  }

  /** Drive the same jobs as the background worker, with a deterministic pause between actions. */
  @Post('action')
  async action(@Body() body: unknown) {
    if (this.busy) throw new ConflictException('Another action is running. Please wait.');
    const input = parseBody(action, body);
    this.busy = true;
    try {
      const order = await this.apply(input);
      let focus = order;
      if (input.type !== 'queue' && input.type !== 'reset' && input.type !== 'settle') {
        const units: string[] = [];
        if (order) {
          const rows = await this.db.esimUnit.findMany({
            orderBy: { id: 'asc' },
            where: { orderItem: { order: { externalOrderId: order, shop: { code: this.orders.get(order)!.shop } } } },
            select: { id: true },
          });
          units.push(...rows.map((u) => u.id));
        } else if (input.type === 'phone') {
          const card = await this.db.esimUnit.findUnique({
            where: { iccid: input.iccid },
            select: { id: true, orderItem: { select: { order: { select: { externalOrderId: true } } } } },
          });
          if (card) {
            units.push(card.id);
            focus = card.orderItem.order.externalOrderId;
          }
        } else if ('id' in input) units.push(input.id);
        // One purchase job processes at most 50 units. Keep later cart lines in this checkout.
        if (order || input.type === 'card') {
          for (let i = 0; i < units.length; i += 50) {
            await this.service(PurchaseJob).runOnce(units.slice(i, i + 50));
            if (i + 50 < units.length) {
              await this.sim.fake.settled();
              await this.service(ProviderEventsJob).runOnce();
            }
          }
        }
        await this.sim.fake.settled();
        await this.service(ProviderEventsJob).runOnce();
        await this.service(DeliveryJob).runOnce();
        await this.service(StoppedCardsJob).terminateInUse(false, units);
        await this.sim.fake.settled();
        await this.service(ProviderEventsJob).runOnce();
      }
      return { order: focus, ...(await this.state()) };
    } finally {
      this.busy = false;
    }
  }
}

export type State = Awaited<ReturnType<StudioController['state']>>;
export type Plan = Awaited<ReturnType<StudioController['catalogue']>>[number];
export type Detail = Awaited<ReturnType<StudioController['detail']>>;
export type Unit = Detail['cards'][number];
