export interface CreateOrderInput {
  productCode: string;
  channelOrderNo: string;
  idempotencyKey: string;
}

export type CreateOrderResult =
  | { kind: 'accepted'; providerOrderNo: string } // the eSIM follows by webhook
  | { kind: 'rejected'; code: string } // nothing was bought
  | { kind: 'unknown'; reason: string }; // it may have been bought: retry with the same key

/** An eSIM the provider issued. */
export interface IssuedEsim {
  iccid: string;
  lpa: string; // the QR code's content
  imsi: string | null;
  msisdn: string | null;
  latestActivationAt: Date;
}

/** One of our orders, as the provider knows it. esim is null until it is issued. */
export interface FoundOrder {
  providerOrderNo: string;
  esim: IssuedEsim | null;
}

/** The provider, in our own words. Also the injection token, which is why it is a class. */
export abstract class ProviderGateway {
  abstract createOrder(input: CreateOrderInput): Promise<CreateOrderResult>;
  /** null when the provider has no such order. Throws when it cannot tell. */
  abstract findOrder(channelOrderNo: string): Promise<FoundOrder | null>;
}
