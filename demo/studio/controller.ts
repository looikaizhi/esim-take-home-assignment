import { Body, ConflictException, Controller, Get, NotFoundException, Param, Post, UseFilters, UseGuards, type Type } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AdminGuard } from '../../src/admin/admin.guard.js';
import { RefusedFilter } from '../../src/admin/refused.filter.js';
import { profitData, profitOf } from '../../src/finance/order-profit.js';
import { DeliveryJob } from '../../src/fulfilment/delivery-job.js';
import { ProviderEventsJob } from '../../src/fulfilment/provider-events-job.js';
import { PurchaseJob } from '../../src/fulfilment/purchase-job.js';
import { PurchaseAdmin } from '../../src/fulfilment/purchase-admin.js';
import { targetPriceMyr } from '../../src/pricing/target-price.js';
import { ProviderRefunds } from '../../src/refunds/provider-refunds.js';
import { Refunds } from '../../src/refunds/refunds.js';
import { StoppedCardsJob } from '../../src/refunds/stopped-cards-job.js';
import { Config } from '../../src/shared/config.js';
import { Database } from '../../src/shared/database.js';
import { parseBody } from '../../src/shared/parse-body.js';
import { Simulator, rule, phone } from './provider.js';

const amount = z.string().regex(/^\d{1,10}(\.\d{1,2})?$/);
const action = z.discriminatedUnion('type', [
  z.object({ type: z.literal('reset') }),
  z.object({ type: z.literal('queue'), rules: z.array(rule).max(50) }),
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
interface PaidOrder {
  orderId: string;
  placedAt: string;
  paidAt: string;
  totalPaidMyr: string;
  items: { itemId: string; sku: string; quantity: number; unitPriceMyr: string }[];
}

@Controller('admin/api/studio')
@UseGuards(AdminGuard)
@UseFilters(RefusedFilter)
export class StudioController {
  private readonly orders = new Map<string, { body: PaidOrder; page: string; submissions: number }>();
  private busy = false;
  constructor(
    private db: Database,
    private config: Config,
    private app: ModuleRef,
    private sim: Simulator,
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
        price:
          (v.listing.shop.code === 'WEB'
            ? v.publishedPriceMyr
            : targetPriceMyr(p.netPriceUsd, v.priceOverrideMyr, this.config.pricing)
          )?.toFixed(2) ?? null,
      })),
    }));
  }

  @Get('state')
  async state() {
    const orders = [...this.orders.values()].reverse().map(({ body }) => ({ id: body.orderId, sku: body.items[0]!.sku }));
    const { queue, cards, events } = this.sim;
    return { orders, queue, cards, events, markup: this.config.pricing.markup.toString(), fx: this.config.pricing.usdToMyr.toString() };
  }

  @Get('orders/:id')
  async detail(@Param('id') id: string) {
    const saved = this.orders.get(id);
    if (!saved) throw new NotFoundException('Order is outside this run.');
    const order = await this.db.order.findFirstOrThrow({ where: { externalOrderId: id, shop: { code: 'WEB' } }, include: profitData });
    const units = order.items.flatMap((item) => item.units).sort((a, b) => a.seq - b.seq);
    const cards = units.map((c) => {
      const attempt = c.attempts.find((a) => a.activeUnitId === c.id) ?? c.attempts.at(-1);
      const refund = c.refundItems[0];
      return {
        id: c.id,
        seq: c.seq,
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
      page: saved.page,
      submissions: saved.submissions,
      cards,
      calls,
      receipts,
      amount: saved.body.totalPaidMyr,
      unit: saved.body.items[0]!.unitPriceMyr,
      profit: profitOf(order, this.config.feeRates),
      costs: order.financeEntries.filter((e) => e.source === 'PROVIDER_COST').length,
    };
  }

  /** The website key never leaves the server. Replays submit the identical paid order. */
  private async submit(body: PaidOrder) {
    const response = await fetch(this.config.publicUrl + '/website/orders', {
      method: 'POST',
      headers: { 'x-api-key': this.config.websiteApiKey, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new ConflictException('Website order failed (HTTP ' + response.status + ').');
    const { orderPage } = (await response.json()) as { orderPage: string };
    this.orders.set(body.orderId, { body, page: orderPage, submissions: 1 + (this.orders.get(body.orderId)?.submissions ?? 0) });
    return body.orderId;
  }

  private async pay(input: Extract<Action, { type: 'pay' }>) {
    const orderId = 'W' + input.request.toUpperCase();
    const saved = this.orders.get(orderId);
    if (saved) {
      const item = saved.body.items[0]!;
      if (item.quantity !== input.qty || item.sku !== input.sku || item.unitPriceMyr !== input.price)
        throw new ConflictException('Checkout details changed.');
      return this.submit(saved.body);
    }
    const row = await this.db.listingVariation.findFirstOrThrow({
      where: { sku: input.sku, listing: { shop: { code: 'WEB' } }, publishedInStock: true, product: { active: true } },
    });
    const price = row.publishedPriceMyr;
    if (!price || !price.eq(input.price)) throw new ConflictException('Price changed. Refresh the plan before checkout.');
    const time = new Date().toISOString();
    return this.submit({
      orderId,
      placedAt: time,
      paidAt: time,
      totalPaidMyr: price.times(input.qty).toFixed(2),
      items: [{ itemId: '1', quantity: input.qty, sku: input.sku, unitPriceMyr: price.toFixed(2) }],
    });
  }

  private async apply(input: Action) {
    switch (input.type) {
      case 'reset':
        this.orders.clear();
        this.sim.reset();
        return;
      case 'queue':
        this.sim.queue = input.rules;
        return;
      case 'pay':
        return this.pay(input);
      case 'replay': {
        const order = this.orders.get(input.order);
        if (!order) throw new NotFoundException();
        return this.submit(order.body);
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
      where: { id: input.id, orderItem: { order: { externalOrderId: { in: [...this.orders.keys()] }, shop: { code: 'WEB' } } } },
      include: { orderItem: true, refundItems: { where: { activeUnitId: input.id } } },
    });
    const refunds = this.service(Refunds);
    const item = card.refundItems[0];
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
      if (input.type !== 'queue' && input.type !== 'reset') {
        const units: string[] = [];
        if (order) {
          const rows = await this.db.esimUnit.findMany({
            where: { orderItem: { order: { externalOrderId: order, shop: { code: 'WEB' } } } },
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
        if (order || input.type === 'card') await this.service(PurchaseJob).runOnce(units);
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
