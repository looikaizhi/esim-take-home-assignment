import { Alert, Button, Descriptions, Drawer, Empty, Flex, Input, Select, Space, Spin, Table, Tag, Tooltip, Typography } from 'antd';
import { useState } from 'react';
import type { CardDetail, Channel, OrderDetail, OrderList, OrderProfit, OrderSummary } from '../../src/admin/api.js';
import { ActionButton, useAct } from './act.js';
import { post, useLoad } from './client.js';
import { OpenRefundDialog, ProductDialog } from './dialogs.js';
import { cardStatus, CardTags, ChannelTag, channels, Copyable, OrderLink, ringgit, time, UsageTag } from './format.js';
import { RefundStatusTag } from './refund-drawer.js';
import { go } from './route.js';

const states: Record<OrderSummary['state'], [string, string]> = {
  unpaid: ['default', 'Not paid'],
  paid: ['processing', 'Paid'],
  shipped: ['success', 'Shipped'],
  cancelled: ['default', 'Cancelled'],
};

export function OrdersPage({ id }: { id: string | undefined }) {
  const [search, setSearch] = useState('');
  const [channel, setChannel] = useState<Channel>();
  const [page, setPage] = useState(1);
  const query = new URLSearchParams({ page: String(page), search, ...(channel ? { channel } : {}) });
  const { data, error, loading, reload } = useLoad<OrderList>(`orders?${query}`);

  return (
    <Flex vertical gap={16}>
      <Flex justify="space-between" align="center" gap={16} wrap>
        <Typography.Title level={3} style={{ margin: 0 }}>
          Orders
        </Typography.Title>
        <Space wrap>
          <Select
            allowClear
            placeholder="Every channel"
            style={{ width: 150 }}
            options={Object.entries(channels).map(([value, label]) => ({ value, label }))}
            onChange={(value: Channel | undefined) => {
              setChannel(value);
              setPage(1);
            }}
          />
          <Input.Search
            allowClear
            placeholder="Order number"
            style={{ width: 240 }}
            onSearch={(value) => {
              setSearch(value);
              setPage(1);
            }}
          />
        </Space>
      </Flex>
      {error && <Alert type="error" title={error} showIcon />}
      <Table<OrderSummary>
        rowKey="id"
        size="middle"
        loading={loading}
        dataSource={data?.orders ?? []}
        scroll={{ x: 'max-content' }}
        pagination={{ current: page, pageSize: 20, total: data?.total ?? 0, showSizeChanger: false, onChange: setPage }}
        columns={[
          { title: 'Order', render: (_, order) => <OrderLink order={order} /> },
          { title: 'Placed (Malaysia)', render: (_, order) => time(order.placedAt) },
          {
            title: 'State',
            render: (_, order) => (
              <Space size={4}>
                <Tag color={states[order.state][0]}>{states[order.state][1]}</Tag>
                {order.reviewNote && (
                  <Tooltip title={order.reviewNote}>
                    <Tag color="warning">Needs a look</Tag>
                  </Tooltip>
                )}
              </Space>
            ),
          },
          { title: 'eSIMs', render: (_, order) => inWords(order.cards) },
          {
            title: 'Profit',
            align: 'right',
            render: (_, order) => (order.profitMyr === null ? '–' : <Profit amount={order.profitMyr} estimated={order.estimated} />),
          },
        ]}
      />
      <OrderDrawer id={id} onChanged={reload} />
    </Flex>
  );
}

/** "2 delivered, 1 on hold". */
function inWords(cards: OrderSummary['cards']): string {
  const counts = new Map<string, number>();
  for (const card of cards) {
    const word = card.refund === 'held' ? 'on hold' : cardStatus[card.status].toLowerCase();
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return [...counts].map(([word, count]) => `${count} ${word}`).join(', ') || '–';
}

function Profit({ amount, estimated }: { amount: string; estimated: boolean }) {
  return (
    <Space size={4}>
      {estimated && <Tag>estimated</Tag>}
      <Typography.Text type={amount.startsWith('-') ? 'danger' : undefined} strong>
        {ringgit(amount)}
      </Typography.Text>
    </Space>
  );
}

function OrderDrawer({ id, onChanged }: { id: string | undefined; onChanged: () => Promise<void> }) {
  const { data: order, error, reload } = useLoad<OrderDetail>(id ? `orders/${id}` : null);
  const refresh = async () => {
    await Promise.all([reload(), onChanged()]);
  };
  return (
    <Drawer
      open={id !== undefined}
      size="min(960px, 100vw)"
      title={order && <Space wrap>{`Order ${order.externalOrderId}`}<ChannelTag order={order} /></Space>}
      onClose={() => go('orders')}
    >
      {error && <Alert type="error" title={error} showIcon />}
      {!order && !error && <Spin />}
      {order && <Order order={order} reload={refresh} />}
    </Drawer>
  );
}

function Order({ order, reload }: { order: OrderDetail; reload: () => Promise<void> }) {
  const act = useAct(reload);
  const [picking, setPicking] = useState<string>();
  const labels = new Map(order.cardDetails.map((card) => [card.id, `${card.label}, ${card.plan}`]));
  return (
    <Flex vertical gap={24}>
      {order.reviewNote && (
        <Alert
          type="warning"
          showIcon
          title={order.reviewNote}
          action={<ActionButton size="small" onAct={() => act(() => post(`orders/${order.id}/reviewed`))}>Done</ActionButton>}
        />
      )}
      {order.items
        .filter((item) => item.canPickProduct)
        .map((item) => (
          <Alert
            key={item.id}
            type="warning"
            showIcon
            title={`We do not know the SKU ${item.sku}, so nothing is bought for it.`}
            action={<Button size="small" onClick={() => setPicking(item.id)}>Pick the product…</Button>}
          />
        ))}
      {picking && (
        <ProductDialog title="Which product is it?" path={`items/${picking}/product`} onClose={() => setPicking(undefined)} reload={reload} />
      )}
      <Descriptions
        size="small"
        column={{ xs: 1, sm: 2, md: 3 }}
        items={[
          { key: 'placed', label: 'Placed', children: time(order.placedAt) },
          { key: 'state', label: 'State', children: `${states[order.state][1]} (${order.channelStatus})` },
          { key: 'paid', label: 'Buyer paid', children: order.buyerPaidMyr ? ringgit(order.buyerPaidMyr) : '–' },
          { key: 'buyer', label: 'Buyer', children: [order.isRepeatBuyer ? 'Bought before' : 'New', order.buyerRegion].filter(Boolean).join(', ') },
          ...(order.orderPage
            ? [{ key: 'page', label: "Buyer's order page", children: <Typography.Text copyable={{ text: location.origin + order.orderPage }}>Copy its address</Typography.Text> }]
            : []),
        ]}
      />
      <section>
        <Typography.Title level={5}>eSIMs</Typography.Title>
        <Cards order={order} reload={reload} />
      </section>
      {order.profit && (
        <section>
          <Typography.Title level={5}>Profit</Typography.Title>
          <ProfitTable profit={order.profit} labels={labels} />
        </section>
      )}
      <section>
        <Typography.Title level={5}>Refunds</Typography.Title>
        {order.refunds.length === 0 && <Typography.Text type="secondary">None</Typography.Text>}
        <Flex vertical gap={8}>
          {order.refunds.map((refund) => (
            <Space key={refund.id} wrap>
              <RefundStatusTag refund={refund} />
              {refund.cards.map((card) => `${card.label}, ${card.plan}`).join('; ') || 'No eSIM'}
              <Typography.Link onClick={() => go('refunds', refund.id)}>Open</Typography.Link>
            </Space>
          ))}
        </Flex>
      </section>
    </Flex>
  );
}

function Cards({ order, reload }: { order: OrderDetail; reload: () => Promise<void> }) {
  const act = useAct(reload);
  const [dialog, setDialog] = useState<{ kind: 'product' | 'refund'; cardId: string }>();
  const close = () => setDialog(undefined);
  return (
    <>
      <Table<CardDetail>
        rowKey="id"
        size="small"
        pagination={false}
        scroll={{ x: 'max-content' }}
        dataSource={order.cardDetails}
        locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="None yet: the order is not paid" /> }}
        expandable={{
          rowExpandable: (card) => card.attempts.length > 0,
          expandedRowRender: (card) => <Attempts card={card} />,
        }}
        columns={[
          {
            title: 'eSIM',
            render: (_, card) => (
              <>
                <div>{card.label}</div>
                <Typography.Text type="secondary">{card.plan}</Typography.Text>
              </>
            ),
          },
          {
            title: 'Status',
            render: (_, card) => (
              <Space size={4} wrap>
                <CardTags status={card.status} refund={card.refund} />
                {card.terminatedAt && <Tag>Ended at the provider</Tag>}
                {card.terminateError && !card.terminatedAt && (
                  <Tooltip title={card.terminateError}>
                    <Tag color="error">Still in use</Tag>
                  </Tooltip>
                )}
              </Space>
            ),
          },
          { title: 'Usage', render: (_, card) => (card.usage ? <UsageTag usage={card.usage} /> : '–') },
          {
            title: 'ICCID and provider order',
            render: (_, card) =>
              card.iccid ? (
                <Flex vertical gap={4} align="start">
                  <Copyable text={card.iccid} />
                  <Copyable text={card.providerOrderNo} />
                </Flex>
              ) : (
                '–'
              ),
          },
          {
            title: '',
            fixed: 'right',
            render: (_, card) => (
              <Space size={4}>
                {card.canResend && (
                  <ActionButton size="small" onAct={() => act(() => post(`cards/${card.id}/resend`), 'Sent again')}>
                    Send again
                  </ActionButton>
                )}
                {card.canRetry && (
                  <>
                    <Button size="small" onClick={() => setDialog({ kind: 'product', cardId: card.id })}>Another product…</Button>
                    <ActionButton size="small" type="primary" onAct={() => act(() => post(`cards/${card.id}/retry`), 'It will be bought in a moment')}>
                      Buy again
                    </ActionButton>
                  </>
                )}
                {card.canRefund && <Button size="small" onClick={() => setDialog({ kind: 'refund', cardId: card.id })}>Refund…</Button>}
              </Space>
            ),
          },
        ]}
      />
      {dialog?.kind === 'product' && (
        <ProductDialog title="Buy another product instead" path={`cards/${dialog.cardId}/retry`} onClose={close} reload={reload} />
      )}
      {dialog?.kind === 'refund' && <OpenRefundDialog orderId={order.id} cardId={dialog.cardId} onClose={close} reload={reload} />}
    </>
  );
}

const attemptStatus: Record<CardDetail['attempts'][number]['status'], string> = {
  PENDING: 'Not answered yet',
  SUBMITTED: 'Accepted, waiting for the eSIM',
  ISSUED: 'Bought',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled before it was sent',
  EXTRA: 'Bought, but not needed',
};

function Attempts({ card }: { card: CardDetail }) {
  return (
    <Flex vertical gap={4}>
      {card.attempts.map((attempt) => (
        <div key={attempt.id}>
          Purchase {attempt.attemptNo} ({attempt.productCode}): {attempt.waitingForAdmin ? 'We do not know whether it was bought' : attemptStatus[attempt.status]}
          {attempt.failure && attempt.status === 'FAILED' ? `: ${attempt.failure}` : ''}
        </div>
      ))}
    </Flex>
  );
}

const sources = { CHANNEL: 'Channel', PROVIDER_COST: 'Provider', PROVIDER_CREDIT: 'Provider' } as const;

interface ProfitRow {
  key: string;
  label: string;
  cardId: string | null;
  source: string;
  amount: string;
  rate: string;
  amountMyr: string | null;
  counted: boolean;
}

/** Every amount of an order's profit, and where it comes from. */
function ProfitTable({ profit, labels }: { profit: OrderProfit; labels: Map<string, string> }) {
  const rows: ProfitRow[] = [
    ...profit.entries.map((entry, i) => ({
      key: `entry-${i}`,
      label: entry.label,
      cardId: entry.cardId,
      source: sources[entry.source],
      amount: `${entry.currency} ${entry.amount}`,
      rate: entry.fxRate ?? '',
      amountMyr: entry.amountMyr,
      counted: entry.counted,
    })),
    ...profit.estimates.map((estimate, i) => ({
      key: `estimate-${i}`,
      label: estimate.label,
      cardId: estimate.cardId,
      source: 'Estimate',
      amount: '',
      rate: '',
      amountMyr: estimate.amountMyr,
      counted: estimate.amountMyr !== null,
    })),
    ...profit.awaitedProviderRefunds.map((awaited, i) => ({
      key: `awaited-${i}`,
      label: 'Provider Refund, to be recorded',
      cardId: awaited.cardId,
      source: 'Provider',
      amount: '',
      rate: '',
      amountMyr: null,
      counted: false,
    })),
  ];
  return (
    <Table<ProfitRow>
      rowKey="key"
      size="small"
      pagination={false}
      scroll={{ x: 'max-content' }}
      dataSource={rows}
      columns={[
        {
          title: 'What',
          render: (_, row) => (
            <>
              <div>{row.label}</div>
              {row.cardId && <Typography.Text type="secondary">{labels.get(row.cardId)}</Typography.Text>}
            </>
          ),
        },
        { title: 'From', render: (_, row) => (row.source === 'Estimate' ? <Tag>estimate</Tag> : row.source) },
        { title: 'Amount', align: 'right', render: (_, row) => row.amount },
        { title: 'Rate', align: 'right', render: (_, row) => row.rate },
        {
          title: 'In MYR',
          align: 'right',
          render: (_, row) => {
            if (row.amountMyr === null) return <Typography.Text type="secondary">not known yet</Typography.Text>;
            return row.counted ? ringgit(row.amountMyr) : <Tooltip title="Counts once all of the platform's money has come"><Typography.Text type="secondary" delete>{ringgit(row.amountMyr)}</Typography.Text></Tooltip>;
          },
        },
      ]}
      summary={() => (
        <Table.Summary.Row>
          <Table.Summary.Cell index={0} colSpan={4}>
            <Typography.Text strong>Profit</Typography.Text>
          </Table.Summary.Cell>
          <Table.Summary.Cell index={4} align="right">
            <Profit amount={profit.profitMyr} estimated={profit.estimated} />
          </Table.Summary.Cell>
        </Table.Summary.Row>
      )}
    />
  );
}
