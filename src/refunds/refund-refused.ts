import { parseMoney, type Decimal } from '../shared/money.js';

/** Somebody asked for a refund, or for a decision on one, that is not possible. */
export class RefundRefused extends Error {}

/** An amount somebody typed: 0 or more. */
export function amountOrRefuse(text: string): Decimal {
  let amount;
  try {
    amount = parseMoney(text);
  } catch (error) {
    throw new RefundRefused((error as Error).message);
  }
  if (amount.lt(0)) throw new RefundRefused('An amount cannot be negative');
  return amount;
}
