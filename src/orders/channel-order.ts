import type { Decimal } from '../shared/money.js';

/** An order as a channel reports it now, in our own words. */
export interface ChannelOrder {
  externalOrderId: string;
  status: 'UNPAID' | 'PAID' | 'CANCELLED';
  /** The channel's own status, as it says it, for admins. */
  channelStatus: string;
  placedAt: Date;
  paidAt: Date | null;
  buyerPaidMyr: Decimal | null;
  items: { externalItemId: string; sku: string; quantity: number; unitPriceMyr: Decimal }[];
  buyer: BuyerDetails | null;
}

export interface BuyerDetails {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  region: string | null;
}
