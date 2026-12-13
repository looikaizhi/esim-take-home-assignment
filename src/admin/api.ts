/** What the admin pages get from the server. Types only: admin-ui/ imports this file too. */
import type { OrderProfit } from '../finance/order-profit.js';
import type { Report } from '../finance/reports.js';
import type { AttemptStatus, Channel, RefundStatus, UnitStatus } from '../generated/prisma/client.js';
import type { Usage } from '../provider/usage.js';
import type { RefundEffect } from '../refunds/card-refund.js';
import type { ProviderRefundState } from '../refunds/provider-refunds.js';

export type { ReportFigures, ReportRow } from '../finance/reports.js';
export type { ReviewedCard } from '../refunds/refunds.js';
export type { AttemptStatus, Channel, OrderProfit, ProviderRefundState, RefundEffect, RefundStatus, UnitStatus, Usage };

export interface OrderRef {
  id: string;
  /** Its number on its channel. */
  externalOrderId: string;
  channel: Channel;
  shopCode: string;
}

export interface OrderSummary extends OrderRef {
  placedAt: string;
  state: 'unpaid' | 'paid' | 'shipped' | 'cancelled';
  cards: { status: UnitStatus; refund: RefundEffect | null }[];
  /** null until it is paid. */
  profitMyr: string | null;
  estimated: boolean;
  reviewNote: string | null;
}

export interface OrderList {
  orders: OrderSummary[];
  total: number;
}

export interface OrderDetail extends OrderSummary {
  channelStatus: string;
  buyerPaidMyr: string | null;
  buyerRegion: string | null;
  isRepeatBuyer: boolean;
  /** On the website: where its buyer sees their cards. */
  orderPage: string | null;
  items: { id: string; plan: string; sku: string; quantity: number; unitPriceMyr: string; canPickProduct: boolean }[];
  cardDetails: CardDetail[];
  profit: OrderProfit | null;
  refunds: RefundDetail[];
}

export interface CardDetail {
  id: string;
  label: string;
  plan: string;
  status: UnitStatus;
  refund: RefundEffect | null;
  iccid: string | null;
  providerOrderNo: string | null;
  /** As the provider last told us; null until it has an eSIM. */
  usage: Usage | null;
  deliveredAt: string | null;
  terminatedAt: string | null;
  terminateError: string | null;
  attempts: { id: string; attemptNo: number; status: AttemptStatus; productCode: string; failure: string | null; waitingForAdmin: boolean }[];
  canResend: boolean;
  canRetry: boolean;
  /** An admin can open a refund of it. */
  canRefund: boolean;
}

export interface RefundDetail {
  id: string;
  order: OrderRef;
  externalRefundId: string;
  status: RefundStatus;
  reason: string | null;
  requestedAt: string;
  decidedAt: string | null;
  totalMyr: string | null;
  cards: RefundedCard[];
  /**
   * decide: we approve or reject it. seller-center: the platform does. confirm-card: the platform
   * approved it, and an admin says which card it was for.
   */
  needs: 'decide' | 'seller-center' | 'confirm-card' | null;
  /**
   * The cards an admin can pick from: more than the refund is for, or, while it must be confirmed,
   * the one there is. Empty when there is nothing to pick or confirm.
   */
  choices: { cardId: string; label: string; sku: string; plan: string; status: UnitStatus }[];
}

export interface RefundList {
  refunds: RefundDetail[];
  total: number;
}

export interface RefundedCard {
  cardId: string;
  label: string;
  sku: string;
  plan: string;
  status: UnitStatus;
  /** Whether it is certain that this is the card, and not only our guess. */
  certain: boolean;
  paidMyr: string;
  buyerRefundMyr: string | null;
}

/** One eSIM we paid for in vain, and how far we are in getting the provider's money back. */
export interface ProviderRefundDetail {
  /** A refunded card, or an extra eSIM: one bought that no card needed. */
  kind: 'refund' | 'extra';
  /** Of the refund's card, or of the purchase attempt. */
  id: string;
  order: OrderRef;
  placedAt: string;
  label: string;
  plan: string;
  providerOrderNo: string | null;
  iccid: string | null;
  costUsd: string;
  state: ProviderRefundState;
  amountUsd: string | null;
}

export interface ProductOption {
  productCode: string;
  plan: string;
  netPriceUsd: string;
}

export interface ShopOption {
  code: string;
  name: string;
  channel: Channel;
}

export interface ListingSummary {
  id: string;
  code: string;
  title: string;
  optionCount: number;
  /** What buyers see now; null before anything was published. */
  lowestMyr: string | null;
  highestMyr: string | null;
  /** Its prices would break its channel's limit, so nothing of it is published. */
  paused: boolean;
  /** How many of its options each of these is so for. */
  needApproval: number;
  pushErrors: number;
  belowCost: number;
}

export interface ListingDetail {
  id: string;
  title: string;
  shopCode: string;
  channel: Channel;
  /** Why it is paused; null when it is not. */
  problem: string | null;
  options: OptionDetail[];
}

export interface OptionDetail {
  variationId: string;
  sku: string;
  data: string;
  days: number;
  costMyr: string;
  defaultMyr: string;
  /** An admin's price, instead of the default. */
  overrideMyr: string | null;
  /** The price it should have. */
  targetMyr: string;
  /** The price buyers see. */
  publishedMyr: string | null;
  /** The provider sells it. */
  onSale: boolean;
  state: 'published' | 'to-publish' | 'needs-approval' | 'push-error' | 'paused';
  /** Also while its listing is paused: approving it may mend that. */
  needsApproval: boolean;
  pushError: string | null;
  /** After the channel's fee. */
  belowCost: boolean;
}

/** A cost change that moves a price by more than 20%. */
export interface PriceChange {
  variationId: string;
  sku: string;
  listingId: string;
  title: string;
  shopCode: string;
  channel: Channel;
  publishedMyr: string;
  newMyr: string;
  /** Such as +28.05%. */
  change: string;
}

/** As the server reports it, but with the destinations' names. */
export type ReportPage = Report;

export interface TodoEntry {
  /** The same as long as its cause is. */
  id: string;
  /** buyer: one is waiting. money: we may lose some. */
  urgency: 'buyer' | 'money' | 'other';
  title: string;
  detail: string;
  order: OrderRef | null;
  /** The affected shop for tasks without an order, if specific to a shop. */
  shopCode?: string;
  since: string | null;
  action: TodoAction;
}

export type TodoAction =
  /** A purchase that failed: buy again, buy another product, or refund. */
  | { kind: 'purchase-failed'; cardId: string; productCode: string; canRefund: boolean; lowBalance: boolean }
  | { kind: 'result-unknown'; attemptId: string }
  | { kind: 'pick-product'; itemId: string }
  | { kind: 'mark-reviewed'; orderId: string }
  | { kind: 'open-order'; orderId: string }
  | { kind: 'open-refund'; refundId: string }
  | { kind: 'contact-provider'; providerOrderNo: string | null; iccid: string | null }
  | { kind: 'provider-refund'; refund: ProviderRefundDetail }
  /** Open the listing; approve the one price that waits, publish the listing again, or set the price of one of its options. */
  | { kind: 'price'; listingId: string; approve: { variationId: string; priceMyr: string } | null; publish: string | null; options: { variationId: string; sku: string; priceMyr: string }[] }
  | { kind: 'sync-products' }
  | { kind: 'retry-event'; eventId: string }
  | { kind: 'poll-shop'; shopId: string }
  /** Go to the shop's platform to authorize us: it gives the address. */
  | { kind: 'authorize-shop'; shopId: string };
