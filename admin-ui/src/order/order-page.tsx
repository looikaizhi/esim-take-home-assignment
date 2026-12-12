import { Alert, App, Button, Checkbox, Input, Modal, QRCode, Result, Spin, Tag, Typography } from 'antd';
import { CalendarClock, Clock3, CircleCheck, RefreshCw, RotateCcw } from 'lucide-react';
import { Brand } from '../ui.js';
import './order.css';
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
    <>
      <header className="site-header">
        <div className="bar">
          <Brand buyer />
        </div>
      </header>
      <main className="buyer">
        {problem === 'not found' ? (
          <Result status="404" title="We cannot find this order" subTitle="Check that the address is the one we sent you, in full." />
        ) : (
          <>
            {problem && <Alert type="error" showIcon title={problem} style={{ marginBottom: 16 }} />}
            {order ? <Cards order={order} reload={load} /> : !problem && <Spin style={{ display: 'block', marginTop: 64 }} />}
          </>
        )}
      </main>
    </>
  );
}

function Cards({ order, reload }: { order: Order; reload: () => Promise<void> }) {
  const [choosing, setChoosing] = useState(false);
  const refundable = order.cards.filter((card) => card.status === 'ready' || card.status === 'preparing');
  return (
    <div className="stack">
      <div className="buyer-title">
        <h1>Your eSIM{order.cards.length === 1 ? '' : 's'}</h1>
        <p>Order {order.orderId}</p>
      </div>
      {order.cards.map((card) => (
        <CardView
          key={card.id}
          card={card}
          refund={order.refunds.find((f) => f.status === 'requested' && f.cards.includes(card.id))}
          reload={reload}
        />
      ))}
      {refundable.length > 0 && (
        <Button type="link" className="refund-link" icon={<RotateCcw size={15} />} onClick={() => setChoosing(true)}>
          Ask for a refund
        </Button>
      )}
      {choosing && (
        <RefundRequest
          cards={refundable}
          onDone={async () => {
            setChoosing(false);
            await reload();
          }}
          onCancel={() => setChoosing(false)}
        />
      )}
    </div>
  );
}

const malaysia = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kuala_Lumpur',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

interface CardProps {
  card: ShownCard;
  refund: ShownRefund | undefined;
  reload: () => Promise<void>;
}

function CardView({ card, refund, reload }: CardProps) {
  const { message, modal } = App.useApp();
  const withdraw = async () => {
    try {
      await call('DELETE', `${page}/refunds/${refund!.id}`);
      void message.success('Your request is taken back');
    } catch {
      void message.error('It could not be taken back: it may be decided already. The page now shows it as it is.');
    }
    await reload();
  };
  const ready = card.status === 'ready' && card.lpa;
  return (
    <section className="panel">
      <div className={ready ? 'plan ready' : 'plan'}>
        <div>
          <small>{card.card}</small>
          <h2>{card.plan}</h2>
        </div>
        <StatusTag status={card.status} />
      </div>
      {card.status === 'ready' && card.lpa && (
        <>
          <div className="install">
            <QRCode value={card.lpa} size={214} bordered={false} />
            <div className="instructions">
              <h3>Install your eSIM</h3>
              <p>
                On your phone, open <b>Settings</b>, then <b>Mobile data</b>. Choose <b>Add eSIM</b> and scan the QR code from another
                screen.
              </p>
              <b>Already on that phone?</b>
              <p>Choose manual setup and enter the activation code below.</p>
              <Typography.Paragraph copyable={{ text: card.lpa }} className="activation">
                <code>{card.lpa}</code>
              </Typography.Paragraph>
            </div>
          </div>
          {(card.latestActivationAt || card.iccid) && (
            <div className="buyer-foot">
              {card.latestActivationAt && (
                <div className="deadline">
                  <CalendarClock size={19} />
                  <div>
                    <b>Activate by {malaysia.format(new Date(card.latestActivationAt))} MYT</b>
                    <p>Your plan starts when you first connect to a network.</p>
                  </div>
                </div>
              )}
              {card.iccid && (
                <div>
                  ICCID <Typography.Text copyable>{card.iccid}</Typography.Text>
                </div>
              )}
            </div>
          )}
        </>
      )}
      {(card.status === 'preparing' || (card.status === 'ready' && !card.lpa)) && (
        <div className="buyer-state">
          <RefreshCw size={19} />
          <p>We’re preparing your eSIM. The QR code will appear here when it’s ready.</p>
        </div>
      )}
      {card.status === 'refund requested' && (
        <div className="buyer-state">
          <Clock3 size={19} />
          <div>
            <p>
              {refund?.canWithdraw ? 'You requested a refund.' : 'A refund was opened for you.'} The activation code is hidden during
              review.
            </p>
            {refund?.canWithdraw && (
              <Button
                onClick={() =>
                  modal.confirm({
                    title: 'Withdraw this request?',
                    content:
                      refund.cards.length > 1
                        ? `The hold will be removed from all ${refund.cards.length} eSIMs in this request.`
                        : 'Your eSIM goes on as before.',
                    okText: 'Withdraw request',
                    cancelText: 'Keep it',
                    onOk: withdraw,
                  })
                }
              >
                Withdraw request
              </Button>
            )}
          </div>
        </div>
      )}
      {card.status === 'refunded' && (
        <div className="buyer-state">
          <CircleCheck size={19} />
          <p>This eSIM has been refunded. Its activation code is hidden.</p>
        </div>
      )}
    </section>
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

function RefundRequest({ cards, onDone, onCancel }: { cards: ShownCard[]; onDone: () => Promise<void>; onCancel: () => void }) {
  const { message } = App.useApp();
  const [selected, setSelected] = useState<string[]>([]);
  // The regular refresh may have changed a card while this dialog was open.
  const picked = selected.filter((id) => cards.some((card) => card.id === id));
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
    <Modal
      open
      title="Ask for a refund"
      onCancel={onCancel}
      onOk={() => void send()}
      okText={picked.length > 1 ? `Request refund for ${picked.length} eSIMs` : 'Request refund'}
      okButtonProps={{ disabled: picked.length === 0 }}
      confirmLoading={busy}
    >
      <div className="stack">
        {cards.map((card) => (
          <label className="refund-choice" key={card.id}>
            <Checkbox
              checked={picked.includes(card.id)}
              onChange={(e) => setSelected(e.target.checked ? [...picked, card.id] : picked.filter((id) => id !== card.id))}
            />
            <span>
              <b>{card.card}</b>
              <small>{card.plan}</small>
            </span>
            <StatusTag status={card.status} />
          </label>
        ))}
        {(!cards.length || picked.length !== selected.length) && (
          <Alert type="warning" showIcon title="An eSIM is no longer available for refund. Check your selection." />
        )}
        <label className="reason">
          Reason (optional)
          <Input.TextArea
            maxLength={500}
            autoSize={{ minRows: 2, maxRows: 5 }}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <Alert
          type="info"
          showIcon
          title="Selected activation codes are hidden during review. Used eSIMs may only qualify for a partial refund."
        />
      </div>
    </Modal>
  );
}
