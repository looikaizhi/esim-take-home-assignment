import { Space, Tag, Typography } from 'antd';
import type { Channel, OrderRef, RefundEffect, UnitStatus, Usage } from '../../src/admin/api.js';
import { Globe } from 'lucide-react';

export const channels: Record<Channel, string> = { SHOPEE: 'Shopee', LAZADA: 'Lazada', WEBSITE: 'Website' };

const malaysia = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kuala_Lumpur',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

/** A time, as it is in Malaysia. */
export const time = (iso: string) => malaysia.format(new Date(iso));

export function ago(iso: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

/** "-28.00" as "−RM 28.00". */
export const ringgit = (amount: string) => (amount.startsWith('-') ? `−RM ${amount.slice(1)}` : `RM ${amount}`);

export function ChannelLabel({ channel, code }: { channel: Channel; code?: string }) {
  return (
    <span className="channel">
      {channel === 'WEBSITE' ? (
        <Globe color="#397bd5" size={17} />
      ) : channel === 'SHOPEE' ? (
        <svg aria-hidden="true" width="17" height="18" viewBox="0 0 20 22">
          <path d="M1 6H19L18 19Q18 21 16 21H4Q2 21 2 19Z" fill="#ef522b" />
          <path d="M6 7V5A4 4 0 0 1 14 5V7" fill="none" stroke="#ef522b" strokeWidth="1.6" />
          <path d="M13 10Q8 7 7.5 11Q7.5 12.5 10 13T13 15.5Q12 19 6.8 16.3" fill="none" stroke="white" strokeWidth="1.4" />
        </svg>
      ) : (
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20">
          <path fill="#ec386e" d="M0 5 6 1 10 3 14 1 20 5 10 12Z" />
          <path fill="#ff8521" d="M0 5 10 10 10 19 0 13Z" />
          <path fill="#7434cb" d="M20 5 10 10 10 19 20 13Z" />
        </svg>
      )}
      {channels[channel]}
      {channel !== 'WEBSITE' && code ? ' ' + code : ''}
    </span>
  );
}

export function ShopTag({ shop }: { shop: Pick<OrderRef, 'channel' | 'shopCode'> }) {
  return <ChannelLabel channel={shop.channel} code={shop.shopCode} />;
}

export function OrderLink({ order }: { order: OrderRef }) {
  return (
    <a className="order-number" href={`#/orders/${order.id}`}>
      {order.externalOrderId}
    </a>
  );
}

const cardColors: Record<UnitStatus, string> = {
  QUEUED: 'default',
  PURCHASING: 'processing',
  ISSUED: 'cyan',
  DELIVERED: 'success',
  FAILED: 'error',
  CANCELLED: 'default',
  REFUNDED: 'default',
};
export const cardStatus: Record<UnitStatus, string> = {
  QUEUED: 'To buy',
  PURCHASING: 'Being bought',
  ISSUED: 'Bought',
  DELIVERED: 'Delivered',
  FAILED: 'Not bought',
  CANCELLED: 'Cancelled',
  REFUNDED: 'Refunded',
};

export function CardTags({ status, refund }: { status: UnitStatus; refund: RefundEffect | null }) {
  return (
    <Space size={4} wrap>
      <Tag color={cardColors[status]}>{cardStatus[status]}</Tag>
      {refund === 'held' && <Tag color="warning">On hold for a refund</Tag>}
      {refund === 'stopped' && status === 'PURCHASING' && <Tag>Refunded</Tag>}
    </Space>
  );
}

const usages: Record<Usage, [string, string]> = {
  unused: ['green', 'Not used'],
  unclear: ['gold', 'May be used'],
  used: ['red', 'Used'],
};

export function UsageTag({ usage }: { usage: Usage }) {
  const [color, text] = usages[usage];
  return <Tag color={color}>{text}</Tag>;
}

/** Something to copy with one click; a dash when there is nothing. */
export function Copyable({ text }: { text: string | null }) {
  if (!text) return <>–</>;
  return (
    <Typography.Text copyable code className="identifier">
      {text}
    </Typography.Text>
  );
}

export function Profit({ amount, estimated }: { amount: string; estimated: boolean }) {
  return (
    <div className="profit-value">
      {estimated && <small>Estimated</small>}
      <Typography.Text type={amount.startsWith('-') ? 'danger' : undefined} strong>
        {ringgit(amount)}
      </Typography.Text>
    </div>
  );
}
