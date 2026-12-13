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
  /** `cancelled`: the channel cancelled this item alone, as Lazada does item by item. */
  items: { externalItemId: string; sku: string; quantity: number; unitPriceMyr: Decimal; cancelled?: boolean }[];
  buyer: BuyerDetails | null;
}

export interface BuyerDetails {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  region: string | null;
}
