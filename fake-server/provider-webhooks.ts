import { signBody } from './sign.js';

/** What the fake provider knows about an eSIM it sold. */
export interface FakeSale {
  idempotencyKey: string;
  channelOrderNo: string;
  productCode: string;
  orderNo: string;
  iccid: string;
  lpa: string;
}

export const LATEST_ACTIVATION = '2026-03-16T04:00:03Z';

/** The webhook bodies the provider sends, signed, as raw JSON. */
export const webhooks = {
  issued(sale: FakeSale, secret: string, timestamp = '2026-01-15T04:00:05Z'): string {
    return signBody(
      {
        code: '0000',
        msg: 'success',
        timestamp,
        data: {
          eventType: 1,
          businessType: 'ESIM',
          idempotencyKey: sale.idempotencyKey,
          orderInfo: {
            orderNo: sale.orderNo,
            channelOrderNo: sale.channelOrderNo,
            iccid: sale.iccid,
            qrCode: sale.lpa,
            imsi: `26003661512${sale.iccid.slice(-4)}`,
            msisdn: `83738${sale.iccid.slice(-4)}`,
            latestActivationTime: LATEST_ACTIVATION,
            createdTime: '2026-01-15T04:00:04Z',
            orderType: 'DAILY',
          },
        },
      },
      secret,
    );
  },

  failed(idempotencyKey: string, code: string, secret: string): string {
    return signBody(
      { code, msg: 'failed', timestamp: '2026-01-15T04:00:05Z', data: { eventType: 1, businessType: 'ESIM', idempotencyKey } },
      secret,
    );
  },

  /** One webhook about each of these eSIMs: the provider sends a list. */
  orderStatus(sales: FakeSale[], orderStatus: string, statusChangeTime: string, secret: string): string {
    return signBody(
      {
        code: '0000',
        msg: 'success',
        timestamp: statusChangeTime,
        data: {
          eventType: 5,
          businessType: 'ESIM',
          data: sales.map((sale) => ({ orderNo: sale.orderNo, channelOrderNo: sale.channelOrderNo, iccid: sale.iccid, orderStatus, statusChangeTime })),
        },
      },
      secret,
    );
  },

  profile(sale: FakeSale, state: string, updateTime: string, secret: string): string {
    return signBody(
      {
        code: '0000',
        msg: 'success',
        timestamp: updateTime,
        data: {
          eventType: 4,
          businessType: 'ESIM',
          data: [
            {
              iccid: sale.iccid,
              state,
              installDevice: 'iPhone 16 Pro',
              installCount: '1',
              installTime: updateTime,
              updateTime,
              iccidOrderList: [sale.orderNo],
            },
          ],
        },
      },
      secret,
    );
  },
};
