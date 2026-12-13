import { Alert, Button, Drawer, Flex, Input, Select, Space, Spin, Tag, Tooltip, Typography } from 'antd';
import { Search, Store, Copy } from 'lucide-react';
import { Heading } from './ui.js';
import { DataTable, rowLink } from './data-table.js';
import { useEffect, useState } from 'react';
import type { CardDetail, Channel, OrderDetail, OrderList, OrderProfit, OrderSummary } from '../../src/admin/api.js';
import { ActionButton, copy, useAct } from './act.js';
import { post, useLoad } from './client.js';
import { OpenRefundDialog, ProductDialog } from './dialogs.js';
import { cardStatus, CardTags, channels, Copyable, OrderLink, Profit, ringgit, ShopTag, time, UsageTag } from './format.js';
import { RefundStatusTag } from './refund-drawer.js';
import { go } from './route.js';

const states: Record<OrderSummary['state'], [string, string]> = {
  unpaid: ['default', 'Not paid'],
  paid: ['processing', 'Paid'],
  shipped: ['success', 'Shipped'],
  cancelled: ['default', 'Cancelled'],
};

export function OrdersPage({ id }: { id: string | undefined }) {
  const [queryText, setQueryText] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    if (queryText === search) return;
    const timer = window.setTimeout(() => {
      setSearch(queryText);
      setPage(1);
    }, 200);
    return () => clearTimeout(timer);
  }, [queryText, search]);
  const [channel, setChannel] = useState<Channel>();
  const [page, setPage] = useState(1);
  const query = new URLSearchParams({ page: String(page), search, ...(channel ? { channel } : {}) });
  const { data, error, loading, reload } = useLoad<OrderList>(`orders?${query}`);

  return (
    <>
      <Heading title="Orders">
        <Input
          aria-label="Search order number"
          className="search-field"
          allowClear
          prefix={<Search size={16} />}
          placeholder="Search order number"
          value={queryText}
          onChange={(e) => setQueryText(e.target.value)}
          onPressEnter={() => {
            setSearch(queryText);
            setPage(1);
          }}
        />
        <Select
          aria-label="Channel"
          prefix={<Store size={16} />}
          value={channel ?? ''}
          options={[{ value: '', label: 'All channels' }, ...Object.entries(channels).map(([value, label]) => ({ value, label }))]}
          onChange={(value: Channel | '') => {
            setChannel(value || undefined);
            setPage(1);
          }}
        />
      </Heading>
      {error && <Alert type="error" title={error} showIcon />}
      <DataTable<OrderSummary>
        onRow={(order) => rowLink(() => go('orders', order.id))}
        locale={{ emptyText: search || channel ? 'No orders match these filters' : 'No orders yet' }}
        rowKey="id"
        size="middle"
        loading={loading}
        dataSource={data?.orders ?? []}

        pagination={{
          current: page,
          pageSize: 20,
          total: data?.total ?? 0,
          showSizeChanger: false,
          showTotal: (n, [a, b]) => `${a}–${b} of ${n} orders`,
          onChange: setPage,
        }}
        columns={[
          { title: 'Order', render: (_, order) => <OrderLink order={order} /> },
          { title: 'Shop', render: (_, order) => <ShopTag shop={order} /> },
          { title: 'Placed (MYT)', render: (_, order) => time(order.placedAt) },
          {
            title: 'Status',
            render: (_, order) => (
              <Space size={4} wrap>
                <Tag color={states[order.state][0]}>{states[order.state][1]}</Tag>
                {order.reviewNote && (
                  <Tooltip title={order.reviewNote}>
                    <Tag color="warning">Review</Tag>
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
    </>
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

export function OrderDrawer({ id, onChanged, close }: { id: string | undefined; onChanged: () => Promise<void>; close?: () => void }) {
  const { data: order, error, reload } = useLoad<OrderDetail>(id ? `orders/${id}` : null);
  const refresh = async () => {
    await Promise.all([reload(), onChanged()]);
  };
  return (
    <Drawer
      open={id !== undefined}
      size="min(855px, 100vw)"
      title={order && `Order ${order.externalOrderId}`}
      onClose={close ?? (() => go('orders'))}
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
          action={
            <ActionButton size="small" onAct={() => act(() => post(`orders/${order.id}/reviewed`))}>
              Mark reviewed
            </ActionButton>
          }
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
            action={
              <Button size="small" onClick={() => setPicking(item.id)}>
                Pick the product…
              </Button>
            }
          />
        ))}
      {picking && (
        <ProductDialog
          title="Which product is it?"
          path={`items/${picking}/product`}
          onClose={() => setPicking(undefined)}
          reload={reload}
        />
      )}
      <dl className="detail-grid">
        <div>
          <dt>Shop</dt>
          <dd>
            <ShopTag shop={order} />
          </dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd>
            <Tag color={states[order.state][0]}>{states[order.state][1]}</Tag> <small>{order.channelStatus}</small>
          </dd>
        </div>
        <div>
          <dt>Placed (MYT)</dt>
          <dd>{time(order.placedAt)}</dd>
        </div>
        <div>
          <dt>Buyer paid</dt>
          <dd>{order.buyerPaidMyr ? ringgit(order.buyerPaidMyr) : '–'}</dd>
        </div>
        <div>
          <dt>Buyer</dt>
          <dd>{[order.isRepeatBuyer ? 'Returning' : 'New', order.buyerRegion].filter(Boolean).join(' · ')}</dd>
        </div>
        {order.orderPage && (
          <div>
            <dt>Buyer page</dt>
            <dd>
              <Button
                type="link"
                size="small"
                icon={<Copy size={14} />}
                onClick={() => void act(() => copy(location.origin + order.orderPage))}
              >
                Copy link
              </Button>
            </dd>
          </div>
        )}
      </dl>
      <section className="detail-section">
        <h3>eSIMs</h3>
        <Cards order={order} reload={reload} />
      </section>
      {order.profit && (
        <section className="detail-section">
          <div className="spread">
            <h3>Profit</h3>
            <Profit amount={order.profit.profitMyr} estimated={order.profit.estimated} />
          </div>
          <ProfitTable profit={order.profit} labels={labels} />
        </section>
      )}
      <section className="detail-section">
        <h3>Refunds</h3>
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
      {!order.cardDetails.length ? (
        <span className="muted">{order.state === 'unpaid' ? 'No eSIMs until payment' : 'No eSIMs yet'}</span>
      ) : (
        <div className="panel">
          {order.cardDetails.map((card) => (
            <article className="line stack" key={card.id}>
              <div className="spread">
                <div>
                  <h3>{card.plan}</h3>
                  <div className="inline">
                    {card.label}
                    <CardTags status={card.status} refund={card.refund} />
                    {card.usage && <UsageTag usage={card.usage} />}
                    {card.terminatedAt && <Tag>Ended at the provider</Tag>}
                    {card.terminateError && !card.terminatedAt && (
                      <Tooltip title={card.terminateError}>
                        <Tag color="error">Still in use</Tag>
                      </Tooltip>
                    )}
                  </div>
                </div>
                <div className="actions">
                  {card.canResend && (
                    <ActionButton size="small" onAct={() => act(() => post(`cards/${card.id}/resend`), 'Sent again')}>
                      Send again
                    </ActionButton>
                  )}
                  {card.canRetry && (
                    <>
                      <Button size="small" onClick={() => setDialog({ kind: 'product', cardId: card.id })}>
                        Another product…
                      </Button>
                      <ActionButton
                        size="small"
                        type="primary"
                        onAct={() => act(() => post(`cards/${card.id}/retry`), 'It will be bought in a moment')}
                      >
                        Buy again
                      </ActionButton>
                    </>
                  )}
                  {card.canRefund && (
                    <Button size="small" onClick={() => setDialog({ kind: 'refund', cardId: card.id })}>
                      Refund…
                    </Button>
                  )}
                </div>
              </div>
              {(card.iccid || card.providerOrderNo) && (
                <dl className="detail-grid">
                  <div>
                    <dt>ICCID</dt>
                    <dd>
                      <Copyable text={card.iccid} />
                    </dd>
                  </div>
                  <div>
                    <dt>Provider order</dt>
                    <dd>
                      <Copyable text={card.providerOrderNo} />
                    </dd>
                  </div>
                  {card.deliveredAt && (
                    <div>
                      <dt>Delivered (MYT)</dt>
                      <dd>{time(card.deliveredAt)}</dd>
                    </div>
                  )}
                </dl>
              )}
              {!!card.attempts.length && (
                <details>
                  <summary>Purchase history</summary>
                  <Attempts card={card} />
                </details>
              )}
            </article>
          ))}
        </div>
      )}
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
          Purchase {attempt.attemptNo} ({attempt.productCode}):{' '}
          {attempt.waitingForAdmin ? 'We do not know whether it was bought' : attemptStatus[attempt.status]}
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
    <DataTable<ProfitRow>
      rowKey="key"
      size="small"
      pagination={false}

      dataSource={rows}
      columns={[
        {
          title: 'Entry',
          render: (_, row) => (
            <>
              <div>{row.label}</div>
              {row.cardId && <Typography.Text type="secondary">{labels.get(row.cardId)}</Typography.Text>}
            </>
          ),
        },
        { title: 'Source', render: (_, row) => (row.source === 'Estimate' ? <Tag>estimate</Tag> : row.source) },
        { title: 'Amount', align: 'right', render: (_, row) => row.amount },
        { title: 'Rate', align: 'right', render: (_, row) => row.rate },
        {
          title: 'In MYR',
          align: 'right',
          render: (_, row) => {
            if (row.amountMyr === null) return <Typography.Text type="secondary">not known yet</Typography.Text>;
            return row.counted ? (
              ringgit(row.amountMyr)
            ) : (
              <Tooltip title="Counts once all of the platform's money has come">
                <Typography.Text type="secondary" delete>
                  {ringgit(row.amountMyr)}
                </Typography.Text>
              </Tooltip>
            );
          },
        },
      ]}
    />
  );
}
