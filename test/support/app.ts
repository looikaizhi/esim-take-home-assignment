import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { App } from 'supertest/types.js';
import { AppModule } from '../../src/app.module.js';
import { Clock } from '../../src/shared/clock.js';
import type { Config } from '../../src/shared/config.js';
import { ProviderGateway } from '../../src/provider/provider-gateway.js';
import { Decimal } from '../../src/shared/money.js';
import { FakeProvider, providerSecret } from './fake-provider.js';
import { requireTestDatabase } from './test-database.js';

export const testPricing = { markup: new Decimal('1.5'), usdToMyr: new Decimal('4.00') };
export const testWebsiteKey = 'test-website-key-of-32-characters';
export const testAdminPassword = 'test-admin-password';
export const testEncryption = { key: Buffer.alloc(32, 9).toString('base64'), version: 1 };

export const testConfig = (databaseUrl = process.env.DATABASE_URL): Config => ({
  databaseUrl: requireTestDatabase(databaseUrl),
  port: 0,
  websiteApiKey: testWebsiteKey,
  adminPassword: testAdminPassword,
  pricing: testPricing,
  provider: { baseUrl: 'http://127.0.0.1:1/openapi', accountId: 'TEST', secret: providerSecret },
  encryption: testEncryption,
  feeRates: { SHOPEE: new Decimal('0.18'), LAZADA: new Decimal('0.08'), WEBSITE: new Decimal('0.03') },
});

/** Time stands still until a test moves it. */
export class TestClock extends Clock {
  private time = new Date('2026-01-15T04:00:00Z');

  now(): Date {
    return new Date(this.time);
  }

  advance(milliseconds: number): void {
    this.time = new Date(this.time.getTime() + milliseconds);
  }
}

/**
 * The real application, but the background loop is not started, the test sets the time, and the
 * provider is the fake one.
 */
export async function startApp({
  databaseUrl = process.env.DATABASE_URL,
  provider = new FakeProvider() as ProviderGateway,
} = {}) {
  const clock = new TestClock();
  const module = await Test.createTestingModule({
    imports: [AppModule.with(testConfig(databaseUrl))],
  })
    .overrideProvider(Clock)
    .useValue(clock)
    .overrideProvider(ProviderGateway)
    .useValue(provider)
    .compile();
  const app: INestApplication<App> = module.createNestApplication({ rawBody: true });
  await app.init();
  return { app, clock, provider };
}
