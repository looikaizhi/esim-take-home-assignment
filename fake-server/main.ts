import { loadConfigOrExit } from '../src/shared/environment.js';
import { startFakeProvider } from './fake-provider.js';

/** Runs the fake provider at PROVIDER_BASE_URL, sending its webhooks to the system on PORT. */
const config = loadConfigOrExit();
const port = Number(new URL(config.provider.baseUrl).port);
if (!port) {
  console.error('PROVIDER_BASE_URL must name a port for the fake provider, such as http://127.0.0.1:3200/openapi');
  process.exit(1);
}
const provider = await startFakeProvider({
  accountId: config.provider.accountId,
  secret: config.provider.secret,
  callbackUrl: `http://127.0.0.1:${config.port}/webhooks/provider`,
  port,
  notifyAfterMs: 1_000,
});
console.log(`Fake provider at ${provider.url}, sending webhooks to ${provider.options.callbackUrl}`);
