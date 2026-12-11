import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { App } from 'supertest/types.js';
import { AppModule } from '../../src/app.module.js';
import { Clock } from '../../src/shared/clock.js';
import { Decimal } from '../../src/shared/money.js';
import { requireTestDatabase } from './test-database.js';

export const testPricing = { markup: new Decimal('1.5'), usdToMyr: new Decimal('4.00') };
export const testWebsiteKey = 'test-website-key-of-32-characters';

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

/** The real application, but the background loop is not started and the test sets the time. */
export async function startApp(databaseUrl = process.env.DATABASE_URL) {
  const clock = new TestClock();
  const module = await Test.createTestingModule({
    imports: [
      AppModule.with({
        databaseUrl: requireTestDatabase(databaseUrl),
        port: 0,
        websiteApiKey: testWebsiteKey,
        pricing: testPricing,
      }),],
  })
    .overrideProvider(Clock)
    .useValue(clock)
    .compile();
  const app: INestApplication<App> = module.createNestApplication();
  await app.init();
  return { app, clock };
}
