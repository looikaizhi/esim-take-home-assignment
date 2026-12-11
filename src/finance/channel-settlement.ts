import type { Decimal } from '../shared/money.js';

/** All the money Shopee or Lazada has paid us, or kept, for an order so far, in our own words. */
export interface ChannelSettlement {
  /** Each with an id that stays the same when its amount is corrected. Money we lose is negative. */
  entries: { id: string; label: string; amountMyr: Decimal; at: Date }[];
  /** Nothing more is to come. A cancelled order that pays nothing is complete without entries. */
  complete: boolean;
}
