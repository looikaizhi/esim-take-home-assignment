import request from 'supertest';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { startApp, testWebsiteKey } from './support/app.js';
import { seedChina } from './support/catalogue.js';
import { useTestDatabase } from './support/database.js';

const db = useTestDatabase();

async function get(key: string | undefined, status: number) {
  const { app } = await startApp();
  onTestFinished(() => app.close());
  const call = request(app.getHttpServer()).get('/website/listings');
  return (key === undefined ? call : call.set('x-api-key', key)).expect(status);
}

const description =
  'Activate this eSIM within 60 days of purchase. The days of your plan count from the first time it connects to a network.';

describe('GET /website/listings', () => {
  beforeEach(() => seedChina(db));

  it("lists the website's listings, options and prices, with prices as text", async () => {
    await db.listingVariation.update({ where: { sku: 'WEB-CN-DAY-UNL-04D' }, data: { publishedInStock: false } });

    const response = await get(testWebsiteKey, 200);

    expect(response.body).toEqual({
      listings: [
        {
          code: 'CN-DAY',
          title: 'China eSIM Daily 1GB & Unlimited · 3–4 Days',
          description,
          options: [
            // cost x 1.5 x 4.00
            { sku: 'WEB-CN-DAY-1GB-03D', data: '1GB/Day', days: 3, priceMyr: '14.88', inStock: true },
            { sku: 'WEB-CN-DAY-1GB-04D', data: '1GB/Day', days: 4, priceMyr: '17.28', inStock: true },
            { sku: 'WEB-CN-DAY-UNL-04D', data: 'Unlimited', days: 4, priceMyr: '73.08', inStock: false },
          ],
        },
        {
          code: 'CN-DATA',
          title: 'China eSIM Data Plan 5GB · 3 Days',
          description,
          options: [{ sku: 'WEB-CN-DATA-5GB-03D', data: '5GB', days: 3, priceMyr: '27.84', inStock: true }],
        },
      ],
    });
  });

  it('shows the price buyers were last shown, not one still to be published', async () => {
    await db.listingVariation.update({ where: { sku: 'WEB-CN-DATA-5GB-03D' }, data: { priceOverrideMyr: '30.00' } });

    const response = await get(testWebsiteKey, 200);

    expect(response.body.listings[1].options[0].priceMyr).toBe('27.84');
  });

  it.each([
    ['no key', undefined],
    ['a wrong key', 'wrong'],
    ['a wrong key of the same length', testWebsiteKey.replace(/.$/, '!')],
  ])('refuses a call with %s', async (_, key) => {
    const response = await get(key, 401);
    expect(response.text).not.toContain('CN-DAY');
  });
});
