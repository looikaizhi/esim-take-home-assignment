import { describe, expect, it } from 'vitest';
import { Decimal, parseMoney, roundMoney } from '../src/shared/money.js';

describe('roundMoney', () => {
  it.each([
    ['0.005', '0.01'],
    ['0.0049', '0.00'],
    ['1.005', '1.01'], // a float would give 1.00
    ['2.675', '2.68'], // a float would give 2.67
    ['19.995', '20.00'],
    ['7', '7.00'],
    ['-0.005', '-0.01'], // money out rounds like money in
  ])('rounds %s half up to %s', (value, expected) => {
    expect(roundMoney(new Decimal(value)).toFixed(2)).toBe(expected);
  });

  it.each([
    // USD cost x 4.4321, worked out by hand
    ['10.64', '47.16'], // 47.157544
    ['50.00', '221.61'], // 221.605 exactly: half up
    ['0.01', '0.04'], // 0.044321
  ])('converts USD %s at 4.4321 to MYR %s', (usd, myr) => {
    expect(roundMoney(new Decimal(usd).times('4.4321')).toFixed(2)).toBe(myr);
  });
});

describe('parseMoney', () => {
  it.each([
    [6.72, '6.72'],
    [37.4, '37.40'],
    [10, '10.00'],
    ['0.29', '0.29'],
  ])('keeps %j exactly', (value, expected) => {
    expect(parseMoney(value).toFixed(2)).toBe(expected);
  });

  it.each([1.005, '6.721', 0.1 + 0.2])('rejects %j: more than 2 decimal places', (value) => {
    expect(() => parseMoney(value)).toThrow('more than 2 decimal places');
  });

  it.each([NaN, Infinity, 1e-7, '', 'abc', '0x10'])('rejects %j: not an amount', (value) => {
    expect(() => parseMoney(value)).toThrow('not an amount');
  });
});
