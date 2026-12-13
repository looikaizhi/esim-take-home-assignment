import { describe, expect, it } from 'vitest';
import { runDemo } from '../demo/run-demo.js';
import { testConfig } from './support/app.js';

async function demo(): Promise<string[]> {
  const lines: string[] = [];
  await runDemo(testConfig(), (line) => lines.push(line.replace(/ {2,}/g, '  ')));
  return lines;
}

describe('the demo', () => {
  it('runs from orders to the report, and prints the same when it is run again', { timeout: 120_000 }, async () => {
    const first = await demo();
    const second = await demo();

    // Priced at 6 x its cost: 4.54, 9.70, 7.96 and 2.94 USD give RM 27.24, 58.20, 47.76 and 17.64.
    expect(first).toEqual(
      expect.arrayContaining([
        '1. Orders  12 paid orders for 21 eSIMs, each sent to us twice.',
        '2. Buying  21 eSIMs bought from the provider: one for each ordered, none twice.',
        "3. Delivery  21 delivered: 14 through the Shopee and Lazada chats, 7 on the website's order pages.",
        '4. Refunds  9 cards refunded and stopped; 3 of them were in use, and were ended at the provider.',
        // 54.48 x 0.82 - 36.32
        'Shopee  A sold  54.48  44.67  -36.32  0.00  8.35  estimated',
        'Lazada  B refunded unused  58.20  0.00  -38.80  38.80  0.00',
        // Half of 47.76 back: 47.76 - 8.60 fee - 23.88 + 4.30 fee returned = 19.58, - 31.84 + 8.00
        'Shopee  C refunded used  47.76  19.58  -31.84  8.00  -4.26',
        // 47.76 - 1.43 the gateway keeps - 23.88 = 22.45, - 31.84 + 8.00
        'Website  C refunded used  47.76  22.45  -31.84  8.00  -1.39',
        // 47.76 - 3.82 fee - 23.88 + 1.91 fee returned = 21.97, - 31.84 + 8.00
        'Lazada  Vietnam  Data plan  1  1  100.00%  -1.87',
        // 52.92 - 1.59 - 17.64 - 35.28 + 11.76
        'Website  D 1 of 3 refunded  52.92  33.69  -35.28  11.76  10.17',
        // 16.53, and the fee of the one refunded: 58.20 x 0.03
        'Website  China  Day pass  3  1  33.33%  14.78',
      ]),
    );
    expect(second).toEqual(first);
  });
});
