import { Space, Tag, Typography } from 'antd';
import type { Channel, OrderRef, RefundEffect, UnitStatus, Usage } from '../../src/admin/api.js';
import { go } from './route.js';

export const channels: Record<Channel, string> = { SHOPEE: 'Shopee', LAZADA: 'Lazada', WEBSITE: 'Website' };
const channelColors: Record<Channel, string> = { SHOPEE: 'orange', LAZADA: 'purple', WEBSITE: 'blue' };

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

export function ShopTag({ shop: { channel, shopCode } }: { shop: { channel: Channel; shopCode: string } }) {
  return <Tag color={channelColors[channel]}>{channel === 'WEBSITE' ? channels[channel] : `${channels[channel]} ${shopCode}`}</Tag>;
}

export function OrderLink({ order }: { order: OrderRef }) {
  return (
    <Space size={4} wrap>
      <Typography.Link onClick={() => go('orders', order.id)}>{order.externalOrderId}</Typography.Link>
      <ShopTag shop={order} />
    </Space>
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
    <Typography.Text copyable code style={{ whiteSpace: 'nowrap' }}>
      {text}
    </Typography.Text>
  );
}

export function Profit({ amount, estimated }: { amount: string; estimated: boolean }) {
  return (
    <Space size={4}>
      {estimated && <Tag>estimated</Tag>}
      <Typography.Text type={amount.startsWith('-') ? 'danger' : undefined} strong>
        {ringgit(amount)}
      </Typography.Text>
    </Space>
  );
}
