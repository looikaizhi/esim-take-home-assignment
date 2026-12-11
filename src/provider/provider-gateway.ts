export interface CreateOrderInput {
  productCode: string;
  channelOrderNo: string;
  idempotencyKey: string;
}

export type CreateOrderResult =
  | { kind: 'accepted'; providerOrderNo: string } // the eSIM follows by webhook
  | { kind: 'rejected'; code: string } // nothing was bought
  | { kind: 'unknown'; reason: string }; // it may have been bought: retry with the same key

/** The provider, in our own words. Also the injection token, which is why it is a class. */
export abstract class ProviderGateway {
  abstract createOrder(input: CreateOrderInput): Promise<CreateOrderResult>;
}
