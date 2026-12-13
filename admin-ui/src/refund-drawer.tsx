import { Alert, Checkbox, Drawer, Flex, Form, Input, App, Button, Space, Spin, Tag, Typography } from 'antd';
import { useEffect, useRef, useState } from 'react';
import type { RefundDetail, RefundedCard, ReviewedCard } from '../../src/admin/api.js';
import { ActionButton, useAct } from './act.js';
import { post, useLoad } from './client.js';
import { CardTags, channels, OrderLink, ShopTag, ringgit, time, UsageTag } from './format.js';

const needs: Record<NonNullable<RefundDetail['needs']>, string> = {
  decide: 'Review',
  'seller-center': 'Seller center',
  'confirm-card': 'Confirm card',
};
const statuses = { REQUESTED: 'Requested', APPROVED: 'Approved', REJECTED: 'Rejected or withdrawn' } as const;

export function RefundStatusTag({ refund }: { refund: RefundDetail }) {
  if (refund.needs) return <Tag color="warning">{needs[refund.needs]}</Tag>;
  return <Tag color={refund.status === 'APPROVED' ? 'success' : 'default'}>{statuses[refund.status]}</Tag>;
}

export function RefundDrawer({ id, onClose, onChanged }: { id: string | undefined; onClose: () => void; onChanged: () => Promise<void> }) {
  const refund = useLoad<RefundDetail>(id ? `refunds/${id}` : null);
  const waiting = refund.data?.needs != null;
  // Asks the provider, so only while there is something to decide.
  const usage = useLoad<ReviewedCard[]>(id && waiting ? `refunds/${id}/usage` : null);
  const reload = async () => {
    // Whether a card was used is asked again too: a refusal may say it changed.
    await Promise.all([refund.reload(), usage.reload(), onChanged()]);
  };
  return (
    <Drawer
      open={id !== undefined}
      size="min(855px, 100vw)"
      title={refund.data ? `Refund · ${refund.data.order.externalOrderId}` : 'Refund'}
      onClose={onClose}
    >
      {refund.error && <Alert type="error" title={refund.error} showIcon />}
      {!refund.data && !refund.error && <Spin />}
      {refund.data && (
        <Refund
          key={refund.data.id}
          refund={refund.data}
          usage={usage.error || usage.loading ? undefined : usage.data}
          usageError={usage.error}
          reload={reload}
        />
      )}
    </Drawer>
  );
}

interface RefundProps {
  refund: RefundDetail;
  usage: ReviewedCard[] | undefined;
  usageError: string | undefined;
  reload: () => Promise<void>;
}

function Refund({ refund, usage, usageError, reload }: RefundProps) {
  const channel = channels[refund.order.channel];
  return (
    <Flex vertical gap={24}>
      <dl className="detail-grid">
        <div>
          <dt>Order</dt>
          <dd>
            <OrderLink order={refund.order} />
          </dd>
        </div>
        <div>
          <dt>Shop</dt>
          <dd>
            <ShopTag shop={refund.order} />
          </dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd>
            <RefundStatusTag refund={refund} />
          </dd>
        </div>
        <div>
          <dt>Requested (MYT)</dt>
          <dd>{time(refund.requestedAt)}</dd>
        </div>
        <div>
          <dt>Decided (MYT)</dt>
          <dd>{refund.decidedAt ? time(refund.decidedAt) : '–'}</dd>
        </div>
        {refund.totalMyr && (
          <div>
            <dt>{channel} refund</dt>
            <dd>{ringgit(refund.totalMyr)}</dd>
          </div>
        )}
      </dl>
      <section className="detail-section">
        <h3>Refund reason</h3>
        <p>{refund.reason || 'No reason provided.'}</p>
      </section>
      {usageError && (
        <Alert
          type="warning"
          showIcon
          title="Couldn’t check eSIM usage"
          description={usageError}
          action={<Button onClick={() => void reload()}>Retry check</Button>}
        />
      )}
      {refund.needs === 'decide' ? (
        <Decision refund={refund} usage={usage} reload={reload} />
      ) : (
        <RefundCards refund={refund} usage={usage} />
      )}
      {refund.needs === 'seller-center' && (
        <Alert
          type="info"
          showIcon
          title={`Decide this refund in ${channel}'s seller center`}
          description="Look above at whether the eSIM was used, then approve or reject it there. The result arrives here by itself. Until then the eSIM is on hold."
        />
      )}
      {refund.choices.length > 0 && <Choice refund={refund} usage={usage} reload={reload} />}
    </Flex>
  );
}

function UsageOf({ cardId, usage }: { cardId: string; usage: ReviewedCard[] | undefined }) {
  const found = usage?.find((card) => card.cardId === cardId);
  return found ? <UsageTag usage={found.usage} /> : <Tag>Usage unavailable</Tag>;
}

function RefundCards({ refund, usage, editing = false }: { refund: RefundDetail; usage?: ReviewedCard[]; editing?: boolean }) {
  return (
    <section className="detail-section">
      <h3>{editing ? 'Review eSIMs' : 'eSIMs'}</h3>
      {refund.cards.length === 0 ? (
        <span className="muted">No eSIMs</span>
      ) : (
        <div className="panel">
          {refund.cards.map((card) => (
            <article key={card.cardId} className="line stack">
              <div className="spread">
                <div>
                  <h3>
                    {card.label} · {card.plan}
                  </h3>
                  <div className="inline">
                    <CardTags status={card.status} refund={refund.needs ? 'held' : null} />
                    {!card.certain && <Tag color="warning">Suggested</Tag>}
                  </div>
                </div>
                {refund.needs && <UsageOf cardId={card.cardId} usage={usage} />}
              </div>
              <div className="spread">
                <span className="muted">
                  Buyer paid <b>{ringgit(card.paidMyr)}</b>
                </span>
                {editing ? (
                  <RefundAmount card={card} />
                ) : (
                  <span>
                    Buyer refund <b>{card.buyerRefundMyr ? ringgit(card.buyerRefundMyr) : '–'}</b>
                  </span>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function RefundAmount({ card }: { card: RefundedCard }) {
  return (
    <Form.Item
      name={card.cardId}
      label="Refund"
      style={{ margin: 0 }}
      rules={[
        { required: true, message: 'Enter an amount' },
        { pattern: /^\d+(\.\d{1,2})?$/, message: 'Use an amount such as 14.88' },
        {
          validator: (_, value) =>
            Number(value) > Number(card.paidMyr) ? Promise.reject(new Error('Cannot exceed the amount paid')) : Promise.resolve(),
        },
      ]}
    >
      <Input prefix="RM" inputMode="decimal" aria-label={`Refund for ${card.label}`} style={{ width: 130 }} />
    </Form.Item>
  );
}

/** A website refund: an amount for each eSIM, then yes or no. */
function Decision({ refund, usage, reload }: { refund: RefundDetail; usage: ReviewedCard[] | undefined; reload: () => Promise<void> }) {
  const [form] = Form.useForm<Record<string, string>>();
  const act = useAct(reload);
  const { modal } = App.useApp();

  const previous = useRef<ReviewedCard[]>([]);
  useEffect(() => {
    if (!usage) return;
    // A failed approval refreshes usage. Never carry a full refund forward
    // when the provider now reports that the card was used.
    for (const card of usage) {
      const last = previous.current.find((c) => c.cardId === card.cardId);
      if (!last || last.usage !== card.usage) form.setFieldValue(card.cardId, card.defaultMyr ?? '');
    }
    previous.current = usage;
  }, [usage, form]);

  function review(approve: boolean) {
    // Freeze the validated amounts and the usage shown with them for this decision.
    const seen = Object.fromEntries((usage ?? []).map((card) => [card.cardId, card.usage]));
    const amounts = form.getFieldsValue();
    modal.confirm({
      title: approve ? 'Approve this refund?' : 'Reject this refund?',
      content: approve ? (
        <div>
          {refund.cards.map((card) => (
            <p key={card.cardId}>
              {card.label} · {card.plan} · <b>{ringgit(amounts[card.cardId]!)}</b>
            </p>
          ))}
          <p>The eSIMs stop permanently. Pay the buyer separately.</p>
        </div>
      ) : (
        'The hold will be removed from these eSIMs.'
      ),
      okText: approve ? 'Approve refund' : 'Reject refund',
      okButtonProps: { danger: true },
      onOk: () =>
        approve
          ? act(() => post(`refunds/${refund.id}/approve`, { amounts, seen }), 'Approved')
          : act(() => post(`refunds/${refund.id}/reject`), 'Refund rejected'),
    });
  }

  return (
    <Form onFinish={() => review(true)} form={form} className="stack" requiredMark={false}>
      <RefundCards refund={refund} usage={usage} editing />
      <Alert
        type="warning"
        showIcon
        title="Approval permanently stops these eSIMs. Pay the buyer separately. This screen only records the refund."
      />
      <div className="actions">
        <Button onClick={() => review(false)}>Reject</Button>
        <Button
          type="primary"
          htmlType="submit"
          disabled={!usage || !refund.cards.every((card) => usage.some((u) => u.cardId === card.cardId))}
        >
          Approve refund
        </Button>
      </div>
    </Form>
  );
}

/** A platform says how many eSIMs were refunded, not which. */
function Choice({ refund, usage, reload }: { refund: RefundDetail; usage: ReviewedCard[] | undefined; reload: () => Promise<void> }) {
  const [picked, setPicked] = useState(refund.cards.map((card) => card.cardId));
  const act = useAct(reload);
  const count = refund.cards.length;
  const { modal } = App.useApp();
  const confirm = async () => {
    const publish = () => act(() => post(`refunds/${refund.id}/confirm`, { cards: picked }), 'Confirmed');
    if (refund.status !== 'APPROVED') return publish();
    await modal.confirm({
      title: count === 1 ? 'Confirm this eSIM?' : `Confirm these ${count} eSIMs?`,
      content: (
        <>
          {refund.choices
            .filter((c) => picked.includes(c.cardId))
            .map((c) => (
              <p key={c.cardId}>
                {c.label} · {c.plan}
              </p>
            ))}
          <p>The selected eSIMs will stop permanently.</p>
        </>
      ),
      okText: 'Confirm and stop',
      okButtonProps: { danger: true },
      onOk: publish,
    });
  };
  return (
    <section>
      <Typography.Title level={5} style={{ marginTop: 0 }}>
        {refund.choices.length === count ? 'Confirm the eSIM' : `Which ${count === 1 ? 'one' : `${count}`} of these ${refund.choices.length}?`}
      </Typography.Title>
      <Typography.Paragraph type="secondary">
        {refund.choices.length === count
          ? `No other eSIM of this plan can be the one ${channels[refund.order.channel]} refunded: the other is another refund's.`
          : `${channels[refund.order.channel]} does not say. Ask the buyer if you are not sure:`}{' '}
        the one you confirm stops for good
        {refund.status === 'APPROVED' ? ' at once.' : ' when the refund is approved. You can still change it until then.'}
      </Typography.Paragraph>
      <Checkbox.Group className="choice-list" value={picked} onChange={(values) => setPicked(count === 1 ? values.slice(-1) : values)}>
        <Flex vertical gap={8}>
          {refund.choices.map((card) => (
            <Checkbox className="choice" key={card.cardId} value={card.cardId}>
              <Space size={8} wrap>
                {card.label}
                <Typography.Text type="secondary">{card.plan}</Typography.Text>
                <CardTags status={card.status} refund={null} />
                <UsageOf cardId={card.cardId} usage={usage} />
              </Space>
            </Checkbox>
          ))}
        </Flex>
      </Checkbox.Group>
      <Flex justify="end" style={{ marginTop: 16 }}>
        <ActionButton type="primary" disabled={picked.length !== count} onAct={confirm}>
          Confirm {count === 1 ? 'this eSIM' : `these ${count} eSIMs`}
        </ActionButton>
      </Flex>
    </section>
  );
}
