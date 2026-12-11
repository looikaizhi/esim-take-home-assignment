import { createHash } from 'node:crypto';
import {
  ProviderGateway,
  type CreateOrderInput,
  type CreateOrderResult,
  type FoundOrder,
} from '../../src/provider/provider-gateway.js';

export const providerSecret = 'test-provider-secret';

export interface Sale {
  idempotencyKey: string;
  channelOrderNo: string;
  productCode: string;
  orderNo: string;
  iccid: string;
  lpa: string;
}

/**
 * The provider, in memory. It sells at most one eSIM per idempotency key, as the real one promises,
 * and signs its webhooks with code of its own, so that a mistake in ours cannot hide.
 */
export class FakeProvider extends ProviderGateway {
  readonly calls: CreateOrderInput[] = [];
  readonly sales = new Map<string, Sale>();
  /** Answers for the next calls, in order. Without one, a call is accepted. */
  readonly script: ((input: CreateOrderInput) => Promise<CreateOrderResult>)[] = [];
  readonly lookups: string[] = [];
  /** Answers for the next order lookups, in order. Without one, the provider tells what it sold. */
  readonly lookupScript: ((channelOrderNo: string) => Promise<FoundOrder | null>)[] = [];

  async createOrder(input: CreateOrderInput): Promise<CreateOrderResult> {
    this.calls.push(input);
    const answer = this.script.shift();
    return answer ? answer(input) : this.accept(input);
  }

  async findOrder(channelOrderNo: string): Promise<FoundOrder | null> {
    this.lookups.push(channelOrderNo);
    const answer = this.lookupScript.shift();
    if (answer) return answer(channelOrderNo);
    const sale = [...this.sales.values()].find((s) => s.channelOrderNo === channelOrderNo);
    if (!sale) return null;
    return {
      providerOrderNo: sale.orderNo,
      esim: {
        iccid: sale.iccid,
        lpa: sale.lpa,
        imsi: null,
        msisdn: null,
        latestActivationAt: new Date('2026-03-16T04:00:03Z'),
      },
    };
  }

  /** The "order created" webhook telling that the purchase with this key failed. */
  failedWebhook(idempotencyKey: string, code: string): string {
    return signed({
      code,
      msg: 'failed',
      timestamp: '2026-01-15T04:00:05Z',
      data: { eventType: 1, businessType: 'ESIM', idempotencyKey },
    });
  }

  accept(input: CreateOrderInput): CreateOrderResult {
    return { kind: 'accepted', providerOrderNo: this.sell(input).orderNo };
  }

  /** Sells the eSIM for this key, once. */
  sell(input: CreateOrderInput): Sale {
    const sold = this.sales.get(input.idempotencyKey);
    if (sold) return sold;
    const n = String(this.sales.size + 1).padStart(4, '0');
    const sale = {
      ...input,
      orderNo: `PV2026011500000${n}`,
      iccid: `899725023000000${n}`,
      lpa: `LPA:1$rsp.provider.example$CARD${n}`,
    };
    this.sales.set(input.idempotencyKey, sale);
    return sale;
  }

  /** The "order created" webhook for a sale, as the raw body the provider would send. */
  issuedWebhook(idempotencyKey: string, timestamp = '2026-01-15T04:00:05Z'): string {
    const sale = this.sales.get(idempotencyKey);
    if (!sale) throw new Error(`The fake provider sold nothing for ${idempotencyKey}`);
    return signed({
      code: '0000',
      msg: 'success',
      timestamp,
      data: {
        eventType: 1,
        businessType: 'ESIM',
        idempotencyKey,
        orderInfo: {
          orderNo: sale.orderNo,
          channelOrderNo: sale.channelOrderNo,
          iccid: sale.iccid,
          qrCode: sale.lpa,
          imsi: `26003661512${sale.iccid.slice(-4)}`,
          msisdn: `83738${sale.iccid.slice(-4)}`,
          latestActivationTime: '2026-03-16T04:00:03Z',
          createdTime: '2026-01-15T04:00:04Z',
          orderType: 'DAILY',
        },
      },
    });
  }
}

/** Signs a body as the provider document describes, written apart from src/provider/signature.ts. */
export function signed(body: Record<string, unknown>): string {
  const pairs: string[] = [];
  const walk = (prefix: string, value: unknown) => {
    if (Array.isArray(value)) value.forEach((item, index) => walk(`${prefix}.${index}`, item));
    else if (value && typeof value === 'object') {
      for (const key of Object.keys(value)) walk(prefix ? `${prefix}.${key}` : key, (value as never)[key]);
    } else if (value !== null && value !== undefined && value !== '') pairs.push(prefix + value);
  };
  walk('', body);
  pairs.sort();
  const sign = createHash('md5').update(`${providerSecret}${pairs.join('')}${providerSecret}`).digest('hex');
  return JSON.stringify({ ...body, sign });
}
