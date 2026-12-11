import { Injectable } from '@nestjs/common';
import { ProviderGateway, type CreateOrderResult } from './provider-gateway.js';

/**
 * Stands in for the provider's HTTP client, which is not written yet. It answers every purchase
 * with "result unknown", so the system never buys and never pays: orders wait, and are retried
 * with the same key. Delete it when the HTTP client exists.
 */
@Injectable()
export class UnconnectedProvider extends ProviderGateway {
  async createOrder(): Promise<CreateOrderResult> {
    return { kind: 'unknown', reason: 'the provider client is not connected yet' };
  }
}
