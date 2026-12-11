import { describe, expect, it } from 'vitest';
import { checkListing } from '../src/catalog/grouping.js';
import { Decimal } from '../src/shared/money.js';

const shopee = { maxOptions: 50, maxPriceRatio: '7' };
const option = (dataOption: string, daysOption: number, price: string) => ({
  dataOption,
  daysOption,
  priceMyr: new Decimal(price),
});
const check = (limits: typeof shopee, ...options: ReturnType<typeof option>[]) =>
  checkListing('Shopee', limits, 'CN-DAY-1-3GB-04-10D', options);

describe('listing limits', () => {
  it('lets the highest price be exactly 7 times the lowest', () => {
    expect(check(shopee, option('1GB/Day', 4, '10.00'), option('3GB/Day', 10, '70.00'))).toEqual([]);
  });

  it('refuses one sen more, naming the listing and the prices', () => {
    expect(check(shopee, option('1GB/Day', 4, '10.00'), option('3GB/Day', 10, '70.01'))).toEqual([
      'Shopee listing CN-DAY-1-3GB-04-10D: its highest price, RM 70.01, is more than 7 × its lowest, RM 10.00',
    ]);
  });

  it('refuses more options than the limit', () => {
    const options = [4, 5, 6].map((days) => option('1GB/Day', days, '10.00'));
    expect(check({ ...shopee, maxOptions: 3 }, ...options)).toEqual([]);
    expect(check({ ...shopee, maxOptions: 2 }, ...options)).toEqual([
      'Shopee listing CN-DAY-1-3GB-04-10D has 3 options; the limit is 2',
    ]);
  });

  it('refuses two products for the same option', () => {
    expect(check(shopee, option('1GB/Day', 4, '10.00'), option('1GB/Day', 4, '11.00'))).toEqual([
      'Shopee listing CN-DAY-1-3GB-04-10D has two products for 1GB/Day × 4 days',
    ]);
  });

  it('checks nothing a channel does not limit', () => {
    const options = [option('1GB/Day', 1, '1.00'), option('Unlimited', 30, '500.00')];
    expect(check({ maxOptions: null, maxPriceRatio: null } as never, ...options)).toEqual([]);
  });
});
