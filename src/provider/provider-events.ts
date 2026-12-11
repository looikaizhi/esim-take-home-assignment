import { z } from 'zod';
import type { IssuedEsim } from './provider-gateway.js';

/** What a provider webhook tells us, in our own words. */
export type ProviderEvent =
  | { kind: 'esim-issued'; idempotencyKey: string; providerOrderNo: string; esim: IssuedEsim }
  | { kind: 'issue-failed'; idempotencyKey: string; code: string }
  | { kind: 'profile-changed' | 'order-status-changed'; changes: StatusChange[] };

/** A new profile state (event 4) or order status (event 5) of one eSIM. */
export interface StatusChange {
  iccid: string;
  providerOrderNos: string[];
  value: string;
  at: Date;
}

// Only as strict as the provider document promises: a correctly signed event we refuse is sent
// again for 2 hours only, and then a paid eSIM would be lost.
const esimIssued = z.object({
  code: z.literal('0000'),
  data: z.object({
    eventType: z.literal(1),
    idempotencyKey: z.string().min(1),
    orderInfo: z.object({
      orderNo: z.string().min(1),
      iccid: z.string().min(1),
      qrCode: z.string().min(1),
      imsi: z.string().nullish(),
      msisdn: z.string().nullish(),
      latestActivationTime: z.iso.datetime({ offset: true }),
    }),
  }),
});

const issueFailed = z.object({
  code: z.string().regex(/^(?!0000$)/),
  data: z.object({ eventType: z.literal(1), idempotencyKey: z.string().min(1) }),
});

const time = z.iso.datetime({ offset: true }).transform((text) => new Date(text));

const profileChanged = z.object({
  data: z.object({
    eventType: z.literal(4),
    data: z
      .array(
        z.object({
          iccid: z.string().min(1),
          state: z.string().min(1),
          updateTime: time,
          iccidOrderList: z.array(z.string()).nullish(),
        }),
      )
      .min(1),
  }),
});

const orderStatusChanged = z.object({
  data: z.object({
    eventType: z.literal(5),
    data: z
      .array(
        z.object({
          orderNo: z.string().min(1),
          iccid: z.string().min(1),
          orderStatus: z.string().min(1),
          statusChangeTime: time,
        }),
      )
      .min(1),
  }),
});

/** Reads a webhook body whose signature has been checked. Throws when its shape is unknown. */
export function parseProviderEvent(body: unknown): ProviderEvent {
  const issued = esimIssued.safeParse(body);
  if (issued.success) {
    const { idempotencyKey, orderInfo } = issued.data.data;
    return {
      kind: 'esim-issued',
      idempotencyKey,
      providerOrderNo: orderInfo.orderNo,
      esim: {
        iccid: orderInfo.iccid,
        lpa: orderInfo.qrCode,
        imsi: orderInfo.imsi ?? null,
        msisdn: orderInfo.msisdn ?? null,
        latestActivationAt: new Date(orderInfo.latestActivationTime),
      },
    };
  }
  const failed = issueFailed.safeParse(body);
  if (failed.success) {
    return { kind: 'issue-failed', idempotencyKey: failed.data.data.idempotencyKey, code: failed.data.code };
  }
  const profile = profileChanged.safeParse(body);
  if (profile.success) {
    return {
      kind: 'profile-changed',
      changes: profile.data.data.data.map((c) => ({
        iccid: c.iccid,
        providerOrderNos: c.iccidOrderList ?? [],
        value: c.state,
        at: c.updateTime,
      })),
    };
  }
  const order = orderStatusChanged.safeParse(body);
  if (order.success) {
    return {
      kind: 'order-status-changed',
      changes: order.data.data.data.map((c) => ({
        iccid: c.iccid,
        providerOrderNos: [c.orderNo],
        value: c.orderStatus,
        at: c.statusChangeTime,
      })),
    };
  }
  throw new Error('The provider event has a shape we do not know');
}
