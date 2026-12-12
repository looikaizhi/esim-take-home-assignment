import { Alert, Checkbox, Descriptions, Drawer, Flex, Form, Input, Popconfirm, Button, Space, Spin, Table, Tag, Typography } from 'antd';
import { useEffect, useState } from 'react';
import type { RefundDetail, RefundedCard, ReviewedCard } from '../../src/admin/api.js';
import { ActionButton, useAct } from './act.js';
import { post, useLoad } from './client.js';
import { CardTags, channels, OrderLink, ringgit, time, UsageTag } from './format.js';

const needs: Record<NonNullable<RefundDetail['needs']>, string> = {
  decide: 'Waiting for your decision',
  'seller-center': 'Waiting in the seller center',
  'confirm-card': 'Say which eSIM it was for',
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
    <Drawer open={id !== undefined} size="min(820px, 100vw)" title="Refund" onClose={onClose}>
      {refund.error && <Alert type="error" title={refund.error} showIcon />}
      {!refund.data && !refund.error && <Spin />}
      {refund.data && <Refund key={refund.data.id} refund={refund.data} usage={usage.data} usageError={usage.error} reload={reload} />}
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
      <Descriptions
        size="small"
        column={{ xs: 1, sm: 2 }}
        items={[
          { key: 'order', label: 'Order', children: <OrderLink order={refund.order} /> },
          { key: 'status', label: 'Status', children: <RefundStatusTag refund={refund} /> },
          { key: 'requested', label: 'Requested', children: time(refund.requestedAt) },
          { key: 'decided', label: 'Decided', children: refund.decidedAt ? time(refund.decidedAt) : '–' },
          { key: 'reason', label: 'Reason', children: refund.reason ?? '–' },
          ...(refund.totalMyr ? [{ key: 'total', label: `${channel} refunds`, children: ringgit(refund.totalMyr) }] : []),
        ]}
      />
      {usageError && <Alert type="warning" showIcon title="Whether it was used is not known" description={usageError} />}
      {refund.needs === 'decide' ? <Decision refund={refund} usage={usage} reload={reload} /> : <CardTable refund={refund} usage={usage} />}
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

const cardColumn = {
  title: 'eSIM',
  render: (_: unknown, card: RefundedCard) => (
    <>
      <Space size={4} wrap>
        {card.label}
        {!card.certain && <Tag color="warning">our guess</Tag>}
      </Space>
      <div>
        <Typography.Text type="secondary">{card.plan}</Typography.Text>
      </div>
    </>
  ),
};
const usageColumn = (usage: ReviewedCard[] | undefined) => ({
  title: 'Used?',
  render: (_: unknown, card: RefundedCard) => <UsageOf cardId={card.cardId} usage={usage} />,
});

function UsageOf({ cardId, usage }: { cardId: string; usage: ReviewedCard[] | undefined }) {
  const found = usage?.find((card) => card.cardId === cardId);
  return found ? <UsageTag usage={found.usage} /> : <Spin size="small" />;
}

function CardTable({ refund, usage }: { refund: RefundDetail; usage: ReviewedCard[] | undefined }) {
  return (
    <Table<RefundedCard>
      rowKey="cardId"
      size="small"
      pagination={false}
      scroll={{ x: 'max-content' }}
      dataSource={refund.cards}
      columns={[
        cardColumn,
        { title: 'Status', render: (_, card) => <CardTags status={card.status} refund={refund.needs ? 'held' : null} /> },
        ...(refund.needs ? [usageColumn(usage)] : []),
        { title: 'Buyer paid', align: 'right', render: (_, card) => ringgit(card.paidMyr) },
        { title: 'Buyer Refund', align: 'right', render: (_, card) => (card.buyerRefundMyr ? ringgit(card.buyerRefundMyr) : '–') },
      ]}
    />
  );
}

/** A website refund: an amount for each eSIM, then yes or no. */
function Decision({ refund, usage, reload }: { refund: RefundDetail; usage: ReviewedCard[] | undefined; reload: () => Promise<void> }) {
  const [form] = Form.useForm<Record<string, string>>();
  const act = useAct(reload);
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    // An unused eSIM goes back in full unless the admin says otherwise; one used since needs an amount.
    for (const { cardId, defaultMyr } of usage ?? []) {
      if (!form.isFieldTouched(cardId)) form.setFieldValue(cardId, defaultMyr ?? undefined);
    }
  }, [usage, form]);

  const ask = () => form.validateFields().then(() => setAsking(true), () => {});
  // With whether each eSIM was used as shown here: the server refuses if one has been used since.
  const seen = Object.fromEntries((usage ?? []).map((card) => [card.cardId, card.usage]));
  const approve = () => act(() => post(`refunds/${refund.id}/approve`, { amounts: form.getFieldsValue(), seen }), 'Approved');
  return (
    <Form form={form}>
      <Table<RefundedCard>
        rowKey="cardId"
        size="small"
        pagination={false}
        scroll={{ x: 'max-content' }}
        dataSource={refund.cards}
        columns={[
          cardColumn,
          { title: 'Status', render: (_, card) => <CardTags status={card.status} refund="held" /> },
          usageColumn(usage),
          { title: 'Buyer paid', align: 'right', render: (_, card) => ringgit(card.paidMyr) },
          {
            title: 'Give back',
            render: (_, card) => (
              <Form.Item
                name={card.cardId}
                style={{ margin: 0 }}
                rules={[
                  { required: true, message: 'Enter an amount' },
                  { pattern: /^\d+(\.\d{1,2})?$/, message: 'Such as 14.88' },
                ]}
              >
                <Input prefix="RM" inputMode="decimal" style={{ width: 130 }} />
              </Form.Item>
            ),
          },
        ]}
      />
      <Flex justify="end" gap={8} style={{ marginTop: 16 }}>
        <ActionButton onAct={() => act(() => post(`refunds/${refund.id}/reject`), 'Rejected: the eSIM works again')}>Reject</ActionButton>
        <Popconfirm
          open={asking}
          title="Approve this refund?"
          description="The eSIMs stop for good. This cannot be undone."
          okText="Approve"
          onConfirm={() => {
            setAsking(false);
            return approve();
          }}
          onCancel={() => setAsking(false)}
        >
          <Button type="primary" disabled={!usage} onClick={() => void ask()}>
            Approve…
          </Button>
        </Popconfirm>
      </Flex>
      <Typography.Paragraph type="secondary" style={{ marginTop: 8, textAlign: 'right' }}>
        Pay the buyer back yourself: the system only records it.
      </Typography.Paragraph>
    </Form>
  );
}

/** A platform says how many eSIMs were refunded, not which. */
function Choice({ refund, usage, reload }: { refund: RefundDetail; usage: ReviewedCard[] | undefined; reload: () => Promise<void> }) {
  const [picked, setPicked] = useState(refund.cards.map((card) => card.cardId));
  const act = useAct(reload);
  const count = refund.cards.length;
  return (
    <section>
      <Typography.Title level={5} style={{ marginTop: 0 }}>
        Which {count === 1 ? 'one' : `${count}`} of these {refund.choices.length}?
      </Typography.Title>
      <Typography.Paragraph type="secondary">
        {channels[refund.order.channel]} does not say. Ask the buyer if you are not sure: the one you confirm stops for good
        {refund.status === 'APPROVED' ? ' at once.' : ' when the refund is approved. You can still change it until then.'}
      </Typography.Paragraph>
      <Checkbox.Group value={picked} onChange={(values) => setPicked(count === 1 ? values.slice(-1) : values)}>
        <Flex vertical gap={8}>
          {refund.choices.map((card) => (
            <Checkbox key={card.cardId} value={card.cardId}>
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
        <ActionButton
          type="primary"
          disabled={picked.length !== count}
          onAct={() => act(() => post(`refunds/${refund.id}/confirm`, { cards: picked }), 'Confirmed')}
        >
          Confirm {count === 1 ? 'this eSIM' : `these ${count} eSIMs`}
        </ActionButton>
      </Flex>
    </section>
  );
}
