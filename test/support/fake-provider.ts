import { LATEST_ACTIVATION, webhooks, type FakeSale } from '../../fake-server/provider-webhooks.js';
import { signBody } from '../../fake-server/sign.js';
import {
  ProviderGateway,
  type CreateOrderInput,
  type CreateOrderResult,
  type FoundOrder,
  type TerminateResult,
} from '../../src/provider/provider-gateway.js';
import type { ProviderProductData } from '../../src/provider/product-list.js';

export const providerSecret = 'test-provider-secret';

export type Sale = FakeSale;

/**
 * The provider, in memory, for business tests. It sells at most one eSIM per idempotency key, as
 * the real one promises, and signs its webhooks with the fake server's code, not ours.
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
        latestActivationAt: new Date(LATEST_ACTIVATION),
      },
      ...(this.statuses.get(sale.idempotencyKey) ?? { orderStatus: 'NOTACTIVE', profileState: 'nodownload' }),
    };
  }

  /** What a lookup says about each eSIM, by key. Without one: not installed, not active. */
  readonly statuses = new Map<string, { orderStatus: string | null; profileState: string | null }>();

  readonly terminations: { providerOrderNo: string; iccid: string }[] = [];
  terminateAnswer: TerminateResult = 'done';

  async terminate(providerOrderNo: string, iccid: string): Promise<TerminateResult> {
    this.terminations.push({ providerOrderNo, iccid });
    return this.terminateAnswer;
  }

  /** What the product list gives, or the error reading it ends with. */
  products: ProviderProductData[] = [];
  productListError: Error | null = null;

  async listProducts(): Promise<ProviderProductData[]> {
    if (this.productListError) throw this.productListError;
    return this.products;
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
  issuedWebhook(idempotencyKey: string, timestamp?: string): string {
    return webhooks.issued(this.sale(idempotencyKey), providerSecret, timestamp);
  }

  /** The "order created" webhook telling that the purchase with this key failed. */
  failedWebhook(idempotencyKey: string, code: string): string {
    return webhooks.failed(idempotencyKey, code, providerSecret);
  }

  /** About the eSIM of this purchase, or of each of these. */
  orderStatusWebhook(idempotencyKeys: string | string[], status: string, at: string): string {
    return webhooks.orderStatus([idempotencyKeys].flat().map((key) => this.sale(key)), status, at, providerSecret);
  }

  profileWebhook(idempotencyKey: string, state: string, at: string): string {
    return webhooks.profile(this.sale(idempotencyKey), state, at, providerSecret);
  }

  private sale(idempotencyKey: string): Sale {
    const sale = this.sales.get(idempotencyKey);
    if (!sale) throw new Error(`The fake provider sold nothing for ${idempotencyKey}`);
    return sale;
  }
}

/** Signs a body as the provider would. */
export function signed(body: Record<string, unknown>): string {
  return signBody(body, providerSecret);
}
