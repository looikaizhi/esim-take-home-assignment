import { describe, expect, it } from 'vitest';
import { targetPriceMyr } from '../src/pricing/target-price.js';
import { Decimal } from '../src/shared/money.js';

const pricing = (usdToMyr: string) => ({ markup: new Decimal('1.5'), usdToMyr: new Decimal(usdToMyr) });

describe('target price', () => {
  it('is the cost x 1.5 x 4.00 by default', () => {
    expect(targetPriceMyr(new Decimal('6.72'), null, pricing('4.00')).toFixed(2)).toBe('40.32');
  });

  it('is rounded once, half up, at the end', () => {
    // 10.64 x 1.5 = 15.96; x 4.4321 = 70.736316
    expect(targetPriceMyr(new Decimal('10.64'), null, pricing('4.4321')).toFixed(2)).toBe('70.74');
    // 0.03 x 1.5 = 0.045; rounding that first would give 0.05 x 4.4321 = 0.22
    expect(targetPriceMyr(new Decimal('0.03'), null, pricing('4.4321')).toFixed(2)).toBe('0.20');
  });

  it('is the admin price when there is one', () => {
    expect(targetPriceMyr(new Decimal('6.72'), new Decimal('99.90'), pricing('4.00')).toFixed(2)).toBe('99.90');
  });
});
