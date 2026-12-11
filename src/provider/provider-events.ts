import { z } from 'zod';

/** What a provider webhook tells us, in our own words. */
export type ProviderEvent =
  | {
      kind: 'esim-issued';
      idempotencyKey: string;
      providerOrderNo: string;
      iccid: string;
      lpa: string;
      imsi: string | null;
      msisdn: string | null;
      latestActivationAt: Date;
    }
  | { kind: 'issue-failed'; idempotencyKey: string; code: string }
  | { kind: 'status-changed' }; // profile (4) or order (5) status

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

const statusChanged = z.object({
  data: z.object({
    eventType: z.union([z.literal(4), z.literal(5)]),
    data: z.array(z.object({ iccid: z.string().min(1) })).min(1),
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
      iccid: orderInfo.iccid,
      lpa: orderInfo.qrCode,
      imsi: orderInfo.imsi ?? null,
      msisdn: orderInfo.msisdn ?? null,
      latestActivationAt: new Date(orderInfo.latestActivationTime),
    };
  }
  const failed = issueFailed.safeParse(body);
  if (failed.success) {
    return { kind: 'issue-failed', idempotencyKey: failed.data.data.idempotencyKey, code: failed.data.code };
  }
  if (statusChanged.safeParse(body).success) return { kind: 'status-changed' };
  throw new Error('The provider event has a shape we do not know');
}
