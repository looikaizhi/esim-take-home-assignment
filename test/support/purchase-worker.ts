// Run as its own process by purchase-killed.spec.ts: buys the queued cards from the provider at
// argv[2], and is killed while it waits for the answer.
import { PurchaseJob } from '../../src/fulfilment/purchase-job.js';
import { HttpProviderGateway } from '../../src/provider/http-provider.js';
import { startApp } from './app.js';
import { providerSecret } from './fake-provider.js';

const provider = new HttpProviderGateway({
  baseUrl: process.argv[2]!, accountId: 'TEST', secret: providerSecret, timeoutMs: 60_000,
});
const { app } = await startApp({ provider });
try {
  await app.get(PurchaseJob).runOnce();
  throw new Error('The purchase was answered: this process should have been killed first');
} finally {
  await app.close();
}
