import { Injectable } from '@nestjs/common';
import { ProviderGateway, type CreateOrderResult, type FoundOrder } from './provider-gateway.js';

/**
 * Stands in for the provider's HTTP client, which is not written yet. It answers every purchase
 * with "result unknown" and cannot look an order up, so the system never buys and never pays:
 * orders are retried with the same key until an admin decides. Delete it when the HTTP client exists.
 */
@Injectable()
export class UnconnectedProvider extends ProviderGateway {
  async createOrder(): Promise<CreateOrderResult> {
    return { kind: 'unknown', reason: 'the provider client is not connected yet' };
  }

  async findOrder(): Promise<FoundOrder | null> {
    throw new Error('The provider client is not connected yet');
  }
}
