/** What the buyer's order page gets from the server. Types only: admin-ui/ imports this file too. */

export interface OrderPage {
  orderId: string;
  cards: ShownCard[];
  refunds: ShownRefund[];
}

/** A card's QR code and details are there only while it is ready. */
export type ShownCard = {
  id: string;
  /** Such as Card 1 of 3. */
  card: string;
  plan: string;
} & (
  | { status: 'preparing' | 'refund requested' | 'refunded' }
  | { status: 'ready'; iccid: string | null; lpa: string | null; latestActivationAt: string | null }
);

export interface ShownRefund {
  id: string;
  status: 'requested' | 'approved' | 'rejected';
  cards: string[];
  /** The buyer asked for it, and it is not decided yet. */
  canWithdraw: boolean;
}
