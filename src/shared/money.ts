import { Prisma } from '../generated/prisma/client.js';

export const Decimal = Prisma.Decimal;
export type Decimal = Prisma.Decimal;

/** The most an amount of money can be: the database keeps 12 digits, 2 after the point. */
const MAX_MONEY = new Decimal('9999999999.99');

/** Reads an amount from outside exactly as written, and rejects one we could only store rounded. */
export function parseMoney(value: string | number): Decimal {
  // JSON numbers arrive as floats. Their shortest text form is what the sender wrote.
  const text = String(value);
  if (!/^-?\d+(\.\d+)?$/.test(text)) throw new Error(`"${text}" is not an amount of money`);
  const amount = new Decimal(text);
  if (amount.decimalPlaces() > 2) throw new Error(`${text} has more than 2 decimal places`);
  if (amount.abs().gt(MAX_MONEY)) throw new Error(`${text} is more than an amount of money can be here, ${MAX_MONEY.toFixed(2)}`);
  return amount;
}

/** The only place money is rounded: half up, to 0.01. */
export function roundMoney(amount: Decimal): Decimal {
  return amount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

/**
 * Shares an amount out by weight. The last part with a weight takes the rounding difference, so
 * the parts add up and one of weight 0, such as a free gift, gets nothing; no part ever has the
 * opposite sign. When no part has a weight, they share equally.
 */
export function splitMoney(total: Decimal, weights: Decimal[]): Decimal[] {
  if (total.lt(0)) return splitMoney(total.neg(), weights).map((part) => part.neg());
  const sum = weights.reduce((a, b) => a.plus(b), new Decimal(0));
  const shares = sum.isZero() ? weights.map(() => new Decimal(1)) : weights;
  const whole = sum.isZero() ? new Decimal(weights.length) : sum;
  const last = shares.findLastIndex((share) => share.gt(0));
  let left = total;
  return shares.map((share, index) => {
    const part = index === last ? left : Decimal.min(left, roundMoney(total.times(share).div(whole)));
    left = left.minus(part);
    return part;
  });
}
