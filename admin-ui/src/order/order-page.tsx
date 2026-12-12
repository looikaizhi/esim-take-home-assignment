import { Alert, App, Button, Card, Checkbox, Flex, Input, Popconfirm, QRCode, Result, Space, Spin, Tag, Typography } from 'antd';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { OrderPage as Order, ShownCard, ShownRefund } from '../../../src/channels/website/order-page-api.js';

/** The order is at this page's own address; asked for JSON, the server gives the order. */
async function call<T>(method: string, path: string, body?: object): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }).catch(() => {
    throw new Error('We cannot be reached right now. Check your connection and try again.');
  });
  // Anything but the order, such as this page itself at another address, is no order.
  if (response.status === 404 || !response.headers.get('content-type')?.includes('json')) throw new NotFound();
  const answer = (await response.json().catch(() => ({}))) as T & { message?: string };
  if (!response.ok) throw new Error(answer.message ?? 'Something went wrong. Please try again.');
  return answer;
}
class NotFound extends Error {}

const page = location.pathname.replace(/\/+$/, '');
/** The page looks again this often: an eSIM, or a decision on a refund, may have come meanwhile. */
const LOOK_AGAIN_MS = 15_000;

export function OrderPage() {
  const [order, setOrder] = useState<Order>();
  const [problem, setProblem] = useState<'not found' | string>();

  // Each look is numbered: an answer that comes after a later look was asked is older, and dropped.
  const looks = useRef(0);
  const load = useCallback(async () => {
    const look = ++looks.current;
    try {
      const found = await call<Order>('GET', page);
      if (look !== looks.current) return;
      setOrder(found);
      setProblem(undefined);
    } catch (error) {
      if (look !== looks.current) return;
      setProblem(error instanceof NotFound ? 'not found' : (error as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), LOOK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [load]);

  return (
    <main style={{ maxWidth: 560, margin: '0 auto', padding: '24px 16px 48px' }}>
      {problem === 'not found' ? (
        <Result status="404" title="We cannot find this order" subTitle="Check that the address is the one we sent you, in full." />
      ) : (
        <>
          {problem && <Alert type="error" showIcon title={problem} style={{ marginBottom: 16 }} />}
          {order ? <Cards order={order} reload={load} /> : !problem && <Spin style={{ display: 'block', marginTop: 64 }} />}
        </>
      )}
    </main>
  );
}

function Cards({ order, reload }: { order: Order; reload: () => Promise<void> }) {
  const [choosing, setChoosing] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const refundable = order.cards.filter((card) => card.status === 'ready' || card.status === 'preparing');
  const stillPicked = picked.filter((id) => refundable.some((card) => card.id === id));

  return (
    <Flex vertical gap={16}>
      <div>
        <Typography.Title level={3} style={{ margin: 0 }}>
          Your eSIM{order.cards.length === 1 ? '' : 's'}
        </Typography.Title>
        <Typography.Text type="secondary">Order {order.orderId}</Typography.Text>
      </div>
      {order.cards.map((card) => (
        <CardView
          key={card.id}
          card={card}
          refund={order.refunds.find((refund) => refund.status === 'requested' && refund.cards.includes(card.id))}
          choosing={choosing && refundable.includes(card)}
          picked={stillPicked.includes(card.id)}
          onPick={(yes) => setPicked(yes ? [...stillPicked, card.id] : stillPicked.filter((id) => id !== card.id))}
          reload={reload}
        />
      ))}
      {refundable.length > 0 &&
        (choosing ? (
          <RefundRequest
            picked={stillPicked}
            onDone={async () => {
              setChoosing(false);
              setPicked([]);
              await reload();
            }}
            onCancel={() => {
              setChoosing(false);
              setPicked([]);
            }}
          />
        ) : (
          <Button type="link" onClick={() => setChoosing(true)} style={{ alignSelf: 'center' }}>
            Ask for a refund
          </Button>
        ))}
    </Flex>
  );
}

const malaysia = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kuala_Lumpur',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

interface CardProps {
  card: ShownCard;
  refund: ShownRefund | undefined;
  choosing: boolean;
  picked: boolean;
  onPick: (yes: boolean) => void;
  reload: () => Promise<void>;
}

function CardView({ card, refund, choosing, picked, onPick, reload }: CardProps) {
  const { message } = App.useApp();
  const withdraw = async () => {
    try {
      await call('DELETE', `${page}/refunds/${refund!.id}`);
      void message.success('Your request is taken back');
    } catch {
      void message.error('It could not be taken back: it may be decided already. The page now shows it as it is.');
    }
    await reload();
  };
  return (
    <Card
      title={
        <Space orientation="vertical" size={0} style={{ padding: '12px 0' }}>
          <span>{card.card}</span>
          <Typography.Text type="secondary" style={{ fontWeight: 'normal' }}>
            {card.plan}
          </Typography.Text>
        </Space>
      }
      extra={<StatusTag status={card.status} />}
    >
      {card.status === 'ready' && card.lpa && (
        <Flex vertical align="center" gap={12}>
          <QRCode value={card.lpa} size={220} bordered={false} />
          <Typography.Paragraph type="secondary" style={{ margin: 0, textAlign: 'center' }}>
            On your phone, go to Settings, then Mobile data, then Add eSIM, and scan this code from another screen.
          </Typography.Paragraph>
          <div style={{ width: '100%' }}>
            <Typography.Text type="secondary">Reading this on that phone? Enter this activation code instead:</Typography.Text>
            <Typography.Paragraph copyable code style={{ wordBreak: 'break-all', marginBottom: 0 }}>
              {card.lpa}
            </Typography.Paragraph>
          </div>
          {card.latestActivationAt && (
            <Alert
              type="info"
              showIcon
              style={{ width: '100%' }}
              title={`Activate by ${malaysia.format(new Date(card.latestActivationAt))} (Malaysia time)`}
              description="The plan's days start from its first connection."
            />
          )}
          {card.iccid && <Typography.Text type="secondary">ICCID {card.iccid}</Typography.Text>}
        </Flex>
      )}
      {card.status === 'preparing' && (
        <Space>
          <Spin size="small" />
          <Typography.Text>We are getting your eSIM ready. Its QR code appears here by itself.</Typography.Text>
        </Space>
      )}
      {card.status === 'refund requested' && (
        <Flex vertical gap={8} align="start">
          <Typography.Text>
            {refund?.canWithdraw ? 'You asked for a refund.' : 'We have opened a refund of this eSIM.'} Its QR code is hidden while it is
            decided.
          </Typography.Text>
          {refund?.canWithdraw && (
            <Popconfirm
              title="Take your request back?"
              description="Your eSIM goes on as before."
              okText="Take it back"
              cancelText="Keep it"
              onConfirm={withdraw}
            >
              <Button>Take my request back</Button>
            </Popconfirm>
          )}
        </Flex>
      )}
      {card.status === 'refunded' && <Typography.Text>This eSIM is refunded, and its code is hidden.</Typography.Text>}
      {choosing && (
        <Checkbox checked={picked} onChange={({ target }) => onPick(target.checked)} style={{ marginTop: 16 }}>
          Refund this eSIM
        </Checkbox>
      )}
    </Card>
  );
}

const statuses: Record<ShownCard['status'], [string, string]> = {
  ready: ['success', 'Ready'],
  preparing: ['processing', 'Being prepared'],
  'refund requested': ['warning', 'Refund requested'],
  refunded: ['default', 'Refunded'],
};

function StatusTag({ status }: { status: ShownCard['status'] }) {
  const [color, text] = statuses[status];
  return <Tag color={color}>{text}</Tag>;
}

function RefundRequest({ picked, onDone, onCancel }: { picked: string[]; onDone: () => Promise<void>; onCancel: () => void }) {
  const { message } = App.useApp();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  // The same request, however often it is sent, as long as it is for the same eSIMs.
  const requestId = useMemo(() => `${Date.now()}-${Math.random().toString(36).slice(2)}`, [picked.join()]);

  const send = async () => {
    setBusy(true);
    try {
      await call('POST', `${page}/refunds`, { requestId, cards: picked, reason: reason.trim() || null });
      void message.success('Your request is sent');
      await onDone();
    } catch {
      void message.error('It could not be sent: one of these eSIMs may have changed meanwhile. The page now shows them as they are.');
      await onDone();
    }
    setBusy(false);
  };
  return (
    <Card>
      <Flex vertical gap={12}>
        <Typography.Text strong>Tick the eSIMs to refund above.</Typography.Text>
        <Input.TextArea
          placeholder="Why? (optional)"
          maxLength={500}
          autoSize={{ minRows: 2, maxRows: 5 }}
          value={reason}
          onChange={({ target }) => setReason(target.value)}
        />
        <Typography.Text type="secondary">
          While we decide, their QR codes are hidden. An eSIM that has been used may not be refunded in full.
        </Typography.Text>
        <Flex gap={8} justify="end">
          <Button onClick={onCancel}>Cancel</Button>
          <Button type="primary" disabled={picked.length === 0} loading={busy} onClick={() => void send()}>
            {picked.length > 1 ? `Ask to refund ${picked.length} eSIMs` : 'Ask for a refund'}
          </Button>
        </Flex>
      </Flex>
    </Card>
  );
}
