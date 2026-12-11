import { Prisma } from '../generated/prisma/client.js';

export const Decimal = Prisma.Decimal;
export type Decimal = Prisma.Decimal;

/** Reads an amount from outside exactly as written, and rejects one we could only store rounded. */
export function parseMoney(value: string | number): Decimal {
  // JSON numbers arrive as floats. Their shortest text form is what the sender wrote.
  const text = String(value);
  if (!/^-?\d+(\.\d+)?$/.test(text)) throw new Error(`"${text}" is not an amount of money`);
  const amount = new Decimal(text);
  if (amount.decimalPlaces() > 2) throw new Error(`${text} has more than 2 decimal places`);
  return amount;
}

/** The only place money is rounded: half up, to 0.01. */
export function roundMoney(amount: Decimal): Decimal {
  return amount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}
