import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { misbehaviourOf, startFakeProvider, type FakeProvider } from '../../fake-server/fake-provider.js';
import { providerEventKey } from '../../src/provider/signature.js';
import type { Config } from '../../src/shared/config.js';

export const scenarios = [
  'normal',
  'notify-three-times',
  'notify-first',
  'accept-then-time-out',
  'time-out-then-4010',
  'fail-then-succeed',
  'never-notify',
  'low-balance',
  'no-card',
  'not-on-sale',
] as const;
export const rule = z.union([z.enum(scenarios), z.number().int().min(400).max(599)]);
export type Rule = z.infer<typeof rule>;
export const phone = z.object({
  type: z.literal('phone'),
  iccid: z.string().regex(/^\d+$/),
  action: z.enum(['install', 'connect', 'used', 'usage', 'success', 'exact', 'failure', 'stale']),
  gb: z.number().min(0).max(10000).optional(),
});
export interface Trace {
  at: string;
  kind: 'Purchase' | 'Webhook' | 'Lookup' | 'Usage';
  key: string;
  name: string;
  result: string;
  rule?: Rule;
  hash?: string;
  eventType?: number;
  fields: Record<string, unknown>;
}

/** One simulator per local server. It observes the fake, never the buyer's activation code. */
export class Simulator {
  fake!: FakeProvider;
  queue: Rule[] = [];
  events: Trace[] = [];
  private installed = new Set<string>();
  private usage = new Map<string, number>();
  private attempts = new Map<string, number>();
  private replays = new Map<string, string>();

  async start(config: Config['provider']) {
    this.fake = await startFakeProvider({
      ...config,
      callbackUrl: '',
      notifyAfterMs: 30,
      nextBehaviour: (call) => {
        const key = call.idempotencyKey;
        const next = this.queue.shift() ?? 'normal';
        const num = (this.attempts.get(key) ?? 0) + 1;
        this.attempts.set(key, num);
        this.events.unshift({
          kind: 'Purchase',
          at: new Date().toISOString(),
          name: 'order/create',
          key,
          rule: next,
          result: 'Request ' + num,
          fields: { ...call, scenario: next },
        });
        return next === 'normal' ? undefined : misbehaviourOf(typeof next === 'number' ? { httpStatus: next } : next);
      },
      onCreateAnswer: (key, answer, delay) => {
        const response = answer as { httpStatus?: number; code?: string; subCode?: string; data?: { orderNo?: string } };
        const result = delay
          ? 'Delayed response'
          : response.httpStatus
            ? 'HTTP ' + response.httpStatus
            : response.subCode
              ? 'Declined · ' + response.subCode
              : 'Accepted';
        this.events.unshift({
          kind: 'Purchase',
          at: new Date().toISOString(),
          name: 'order/create response',
          key,
          result,
          fields: {
            code: response.code,
            subCode: response.subCode,
            httpStatus: response.httpStatus ?? 200,
            orderNo: response.data?.orderNo,
            delayMs: delay,
          },
        });
      },
      onLookup: (channelOrderNo) => {
        const sale = [...this.fake.sales.values()].find((x) => x.channelOrderNo === channelOrderNo);
        if (sale && this.attempts.has(sale.idempotencyKey))
          this.events.unshift({
            kind: 'Lookup',
            key: sale.idempotencyKey,
            at: new Date().toISOString(),
            name: 'order/orders',
            result: sale.status,
            fields: { channelOrderNo, orderNo: sale.orderNo, iccid: sale.iccid },
          });
      },
      onDelivery: (raw, status, ok) => {
        const { data, code, timestamp } = JSON.parse(raw);
        const iccid = data.orderInfo?.iccid ?? data.data?.[0]?.iccid;
        const key: string = data.idempotencyKey ?? [...this.fake.sales.values()].find((s) => s.iccid === iccid)?.idempotencyKey;
        if (!this.attempts.has(key)) return;
        const eventType = Number(data.eventType);
        const fields =
          eventType === 1
            ? { idempotencyKey: key, iccid, orderNo: data.orderInfo?.orderNo, channelOrderNo: data.orderInfo?.channelOrderNo }
            : data.data[0];
        this.events.unshift({
          kind: 'Webhook',
          key,
          at: new Date().toISOString(),
          eventType,
          // The key the system stores the event under, to find it there.
          hash: providerEventKey(JSON.parse(raw)),
          name:
            this.replays.get(key) ??
            (eventType === 4
              ? 'Profile installed'
              : eventType === 5
                ? 'Status · ' + fields.orderStatus
                : code === '0000'
                  ? 'Issuance'
                  : 'Issue failed'),
          result: status ? 'HTTP ' + status + (ok ? '' : ' · retry') : 'No response',
          fields: { eventType, code, timestamp, ...fields },
        });
      },
    });
  }

  reset() {
    this.queue = [];
    this.events = [];
    this.attempts.clear();
    this.installed.clear();
    this.usage.clear();
  }

  get cards() {
    return [...this.fake.sales.values()]
      .filter((s) => this.attempts.has(s.idempotencyKey))
      .map(({ iccid, orderNo, channelOrderNo, idempotencyKey, productCode, status }) => ({
        iccid,
        orderNo,
        channelOrderNo,
        idempotencyKey,
        productCode,
        status,
        installed: this.installed.has(iccid),
        used: this.usage.get(iccid) ?? 0,
      }))
      .reverse();
  }

  async update(input: z.infer<typeof phone>, limit: number, daily: boolean) {
    const { action, iccid, gb } = input;
    const sale = [...this.fake.sales.values()].find((s) => s.iccid === iccid && this.attempts.has(s.idempotencyKey));
    if (!sale) throw new NotFoundException('No such eSIM in this run.');
    const { idempotencyKey: key, status } = sale;
    const conflict = () => new ConflictException('The eSIM changed. Refresh before continuing.');
    switch (action) {
      case 'install':
        if (status !== 'NOTACTIVE' || this.installed.has(iccid)) throw conflict();
        await this.fake.install(sale);
        this.installed.add(iccid);
        break;
      case 'connect':
        if (status !== 'NOTACTIVE' || !this.installed.has(iccid)) throw conflict();
        await this.fake.setOrderStatus(iccid, 'INUSE');
        break;
      case 'used':
      case 'usage': {
        if (status !== 'INUSE') throw conflict();
        const amount = action === 'used' ? (daily ? (this.usage.get(iccid) ?? 0) : limit) : gb;
        if (amount === undefined || amount > limit) throw new BadRequestException('Check the data allowance.');
        this.usage.set(iccid, amount);
        this.events.unshift({
          at: new Date().toISOString(),
          key,
          kind: 'Usage',
          name: 'Usage adjusted',
          result: amount + ' GB',
          fields: { iccid, usedGB: amount, period: daily ? 'today' : 'total' },
        });
        if (action === 'used' || (!daily && amount === limit)) await this.fake.setOrderStatus(iccid, 'USED');
        break;
      }
      default:
        this.replays.set(
          key,
          { success: 'Resent issuance', exact: 'Repeated payload', failure: 'Late failure', stale: 'Stale status' }[action],
        );
        try {
          await this.fake.resend(sale, action);
        } finally {
          this.replays.delete(key);
        }
    }
  }
}
