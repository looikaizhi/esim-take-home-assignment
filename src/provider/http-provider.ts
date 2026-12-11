import { z } from 'zod';
import { parseProductPage, type ProviderProductData } from './product-list.js';
import {
  ProviderGateway,
  type CreateOrderInput,
  type CreateOrderResult,
  type FoundOrder,
  type TerminateResult,
} from './provider-gateway.js';
import { refusalOf } from './refusals.js';

export interface ProviderConnection {
  baseUrl: string; // ends in /openapi
  accountId: string;
  secret: string;
  timeoutMs: number;
}

/** The provider could not be reached, or answered in a way we cannot read. */
class Unreachable extends Error {}

const envelope = z.object({
  code: z.string(),
  msg: z.string().nullish(),
  subCode: z.string().nullish(),
  data: z.unknown().optional(),
});
type Envelope = z.infer<typeof envelope>;

const token = z.object({ accessToken: z.string().min(1), expires: z.number().positive() });
const created = z.object({ orderNo: z.string().min(1) });
const orders = z.object({
  list: z.array(
    z.object({
      orderNo: z.string().min(1),
      orderStatus: z.string().nullish(),
      profileStatus: z.string().nullish(),
      qrCode: z.string().nullish(),
      latestActivationTime: z.iso.datetime({ offset: true }).nullish(),
      cardInfo: z
        .object({ iccid: z.string().nullish(), imsi: z.string().nullish(), msisdn: z.string().nullish() })
        .nullish(),
    }),
  ),
});

const PAGE_SIZE = 100;
const TOKEN_EXPIRED = ['2003', '2004'];

/** The provider's HTTP API (docs/provider-api.md): token, products, create, find and terminate. */
export class HttpProviderGateway extends ProviderGateway {
  private token: { value: string; renewAfter: number } | null = null;
  private tokenRequest: Promise<string> | null = null;

  constructor(private readonly connection: ProviderConnection) {
    super();
  }

  async listProducts(): Promise<ProviderProductData[]> {
    const products: ProviderProductData[] = [];
    for (let pageNum = 1; ; pageNum++) {
      const page = parseProductPage(await this.call('/eSIMApi/v2/products/list', { pageNum, pageSize: PAGE_SIZE }));
      products.push(...page.products);
      if (products.length >= page.total || page.products.length === 0) {
        if (products.length !== page.total) {
          throw new Error(`Product list gave ${products.length} of ${page.total} products`);
        }
        return products;
      }
    }
  }

  async createOrder(input: CreateOrderInput): Promise<CreateOrderResult> {
    let answer: Envelope;
    try {
      const { productCode, channelOrderNo, idempotencyKey } = input;
      answer = await this.call('/eSIMApi/v2/order/create', { productCode, channelOrderNo, idempotencyKey });
    } catch (error) {
      return { kind: 'unknown', reason: (error as Error).message };
    }
    if (answer.code === '0000') {
      const data = created.safeParse(answer.data);
      return data.success
        ? { kind: 'accepted', providerOrderNo: data.data.orderNo }
        : { kind: 'unknown', reason: 'Accepted without an order number' };
    }
    // subCode 5000 means "still processing"; it is not a refusal we know, so it stays unknown.
    if (answer.code === '5000' && refusalOf(answer.subCode ?? null)) {
      return { kind: 'rejected', code: answer.subCode! };
    }
    return { kind: 'unknown', reason: `Code ${answer.code}${answer.subCode ? `/${answer.subCode}` : ''}` };
  }

  async findOrder(channelOrderNo: string): Promise<FoundOrder | null> {
    const answer = await this.call('/eSIMApi/v2/order/orders', { channelOrderNo });
    if (answer.code !== '0000') throw new Error(`Order lookup answered ${answer.code}/${answer.subCode ?? ''}`);
    const [order] = orders.parse(answer.data).list;
    if (!order) return null;
    const iccid = order.cardInfo?.iccid;
    return {
      providerOrderNo: order.orderNo,
      esim:
        iccid && order.qrCode && order.latestActivationTime
          ? {
              iccid,
              lpa: order.qrCode,
              imsi: order.cardInfo?.imsi ?? null,
              msisdn: order.cardInfo?.msisdn ?? null,
              latestActivationAt: new Date(order.latestActivationTime),
            }
          : null,
      orderStatus: order.orderStatus ?? null,
      profileState: order.profileStatus ?? null,
    };
  }

  async terminate(providerOrderNo: string, iccid: string): Promise<TerminateResult> {
    const answer = await this.call('/eSIMApi/v2/order/terminate', { orderNo: providerOrderNo, iccid });
    if (answer.code === '0000') return 'done';
    if (answer.code === '5000' && answer.subCode === '6001') return 'unsupported';
    if (answer.code === '5000' && answer.subCode === '5003') return 'not-allowed';
    throw new Error(`Terminate answered ${answer.code}/${answer.subCode ?? ''}`);
  }

  /**
   * Calls with our token. An expired or unknown token is renewed, and the call made once more.
   * Everything a call takes, token requests included, shares one time limit.
   */
  private async call(path: string, body: object): Promise<Envelope> {
    const deadline = AbortSignal.timeout(this.connection.timeoutMs);
    const used = await this.currentToken(deadline);
    const answer = await this.post(path, body, deadline, used);
    if (!TOKEN_EXPIRED.includes(answer.code)) return answer;
    // Another call may have renewed it meanwhile: only the token this call used is dropped.
    if (this.token?.value === used) this.token = null;
    return this.post(path, body, deadline, await this.currentToken(deadline));
  }

  private async currentToken(deadline: AbortSignal): Promise<string> {
    if (this.token && Date.now() < this.token.renewAfter) return this.token.value;
    // One request for everyone who needs a token now.
    this.tokenRequest ??= this.requestToken(deadline).finally(() => {
      this.tokenRequest = null;
    });
    return this.tokenRequest;
  }

  private async requestToken(deadline: AbortSignal): Promise<string> {
    const { accountId, secret } = this.connection;
    const answer = await this.post('/oauth/token', { accountId, secret }, deadline);
    const data = answer.code === '0000' ? token.safeParse(answer.data) : null;
    if (!data?.success) throw new Unreachable(`Token request answered ${answer.code}`);
    // Renewed a minute early, so that it does not expire during a call.
    this.token = { value: data.data.accessToken, renewAfter: Date.now() + (data.data.expires - 60) * 1000 };
    return this.token.value;
  }

  private async post(path: string, body: object, deadline: AbortSignal, accessToken?: string): Promise<Envelope> {
    let response: Response;
    try {
      response = await fetch(this.connection.baseUrl + path, {
        method: 'POST',
        headers: {
          'content-type': 'application/json;charset=UTF-8',
          ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
        },
        body: JSON.stringify(body),
        signal: deadline,
      });
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      throw new Unreachable(timedOut ? `No answer within ${this.connection.timeoutMs} ms` : 'Provider unreachable');
    }
    if (!response.ok) throw new Unreachable(`HTTP ${response.status}`);
    const parsed = envelope.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new Unreachable('An answer we cannot read');
    return parsed.data;
  }
}
