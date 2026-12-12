import type { RefundStatus } from '../generated/prisma/client.js';
import type { Decimal } from '../shared/money.js';

/** A refund as Shopee or Lazada reports it now, in our own words. */
export interface ChannelRefund {
  externalRefundId: string;
  /** The id this refund was reported under before the platform gave it one of its own: that refund becomes this one. */
  replaces?: string;
  /** REJECTED also when the buyer took it back. */
  status: RefundStatus;
  /** The platform's code for it, never the buyer's own words. */
  reason: string | null;
  /** What the buyer gets back in all; null while the platform does not say. */
  totalMyr: Decimal | null;
  requestedAt: Date;
  /** How many cards of each item: the platform does not say which. */
  items: { externalItemId: string; quantity: number }[];
}
