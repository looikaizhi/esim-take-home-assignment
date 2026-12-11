import { Alert, Button, Card, Empty, Flex, Popconfirm, Space, Spin, Typography } from 'antd';
import { useState } from 'react';
import type { ProviderRefundDetail, TodoEntry } from '../../src/admin/api.js';
import { ActionButton, copy, useAct } from './act.js';
import { post, type Loaded } from './client.js';
import { OpenRefundDialog, PriceDialog, ProductDialog, ProviderRefundDialog } from './dialogs.js';
import { ago, OrderLink } from './format.js';
import { forProvider, pathOf } from './provider-refunds.js';
import { go } from './route.js';

const sections: { urgency: TodoEntry['urgency']; title: string; color: string }[] = [
  { urgency: 'buyer', title: 'A buyer is waiting', color: '#dc2626' },
  { urgency: 'money', title: 'Money at risk', color: '#d97706' },
  { urgency: 'other', title: 'Everything else', color: '#6b7280' },
];

export function TodoPage({ todo }: { todo: Loaded<TodoEntry[]> }) {
  const { data: entries, error, reload } = todo;
  return (
    <Flex vertical gap={24}>
      <Typography.Title level={3} style={{ margin: 0 }}>
        To-do
      </Typography.Title>
      {error && <Alert type="error" title={error} showIcon />}
      {!entries && !error && <Spin />}
      {entries?.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Nothing needs you right now" />}
      {sections.map(({ urgency, title, color }) => {
        const own = entries?.filter((entry) => entry.urgency === urgency) ?? [];
        if (own.length === 0) return null;
        return (
          <section key={urgency}>
            <Typography.Title level={5} style={{ color, marginTop: 0 }}>
              {title} ({own.length})
            </Typography.Title>
            <Flex vertical gap={8}>
              {own.map((entry) => (
                <Card key={entry.id} size="small" style={{ borderLeft: `3px solid ${color}` }}>
                  <Flex justify="space-between" align="center" gap={16} wrap>
                    <div style={{ flex: '1 1 360px', minWidth: 0 }}>
                      <Space size={8} wrap>
                        <Typography.Text strong>{entry.title}</Typography.Text>
                        {entry.order && <OrderLink order={entry.order} />}
                        {entry.since && <Typography.Text type="secondary">{ago(entry.since)}</Typography.Text>}
                      </Space>
                      <Typography.Paragraph type="secondary" style={{ margin: 0, overflowWrap: 'anywhere' }}>
                        {entry.detail}
                      </Typography.Paragraph>
                    </div>
                    <Remedies entry={entry} reload={reload} />
                  </Flex>
                </Card>
              ))}
            </Flex>
          </section>
        );
      })}
    </Flex>
  );
}

type Dialog =
  | { kind: 'product'; title: string; path: string }
  | { kind: 'refund'; orderId: string; cardId: string }
  | { kind: 'provider-refund'; refund: ProviderRefundDetail }
  | { kind: 'price'; options: { variationId: string; sku: string; priceMyr: string }[] };

/** What can be done about an entry, right here. */
function Remedies({ entry, reload }: { entry: TodoEntry; reload: () => Promise<void> }) {
  const [dialog, setDialog] = useState<Dialog>();
  const act = useAct(reload);
  const { action, order } = entry;
  const close = () => setDialog(undefined);

  return (
    <Space wrap>
      {buttons()}
      {dialog?.kind === 'product' && <ProductDialog {...dialog} onClose={close} reload={reload} />}
      {dialog?.kind === 'refund' && <OpenRefundDialog {...dialog} onClose={close} reload={reload} />}
      {dialog?.kind === 'provider-refund' && <ProviderRefundDialog {...dialog} onClose={close} reload={reload} />}
      {dialog?.kind === 'price' && <PriceDialog {...dialog} onClose={close} reload={reload} />}
    </Space>
  );

  function buttons() {
    switch (action.kind) {
      case 'purchase-failed':
        return (
          <>
            {action.canRefund && order && (
              <Button onClick={() => setDialog({ kind: 'refund', orderId: order.id, cardId: action.cardId })}>Refund…</Button>
            )}
            <Button onClick={() => setDialog({ kind: 'product', title: 'Buy another product instead', path: `cards/${action.cardId}/retry` })}>
              Another product…
            </Button>
            {action.lowBalance && (
              <ActionButton
                onAct={() =>
                  act(async () => `${(await post<{ retried: number }>('cards/retry-after-top-up')).retried} will be bought again in a moment`)
                }
              >
                Topped up: buy all again
              </ActionButton>
            )}
            <ActionButton type="primary" onAct={() => act(() => post(`cards/${action.cardId}/retry`), 'It will be bought in a moment')}>
              Buy again
            </ActionButton>
          </>
        );
      case 'result-unknown':
        return (
          <>
            <Popconfirm
              title="Did you check with the provider?"
              description="If it was bought after all, buying it again costs us a second eSIM."
              okText="It was not bought"
              onConfirm={() => act(() => post(`attempts/${action.attemptId}/not-bought`))}
            >
              <Button>It was not bought…</Button>
            </Popconfirm>
            <ActionButton
              type="primary"
              onAct={() =>
                act(async () => {
                  const { result } = await post<{ result: string }>(`attempts/${action.attemptId}/look-up`);
                  if (result !== 'found') throw new Error('The provider does not know this order');
                  return 'The provider has it: the eSIM follows, or is here already';
                })
              }
            >
              Look it up again
            </ActionButton>
          </>
        );
      case 'pick-product':
        return (
          <Button type="primary" onClick={() => setDialog({ kind: 'product', title: 'Which product is it?', path: `items/${action.itemId}/product` })}>
            Pick the product…
          </Button>
        );
      case 'mark-reviewed':
        return (
          <>
            <Button onClick={() => go('orders', action.orderId)}>Open the order</Button>
            <ActionButton type="primary" onAct={() => act(() => post(`orders/${action.orderId}/reviewed`))}>
              Done
            </ActionButton>
          </>
        );
      case 'open-order':
        return (
          <Button type="primary" onClick={() => go('orders', action.orderId)}>
            Open the order
          </Button>
        );
      case 'open-refund':
        return (
          <Button type="primary" onClick={() => go('refunds', action.refundId)}>
            Open the refund
          </Button>
        );
      case 'contact-provider':
        return (
          <ActionButton type="primary" onAct={() => act(() => copy(forProvider(action)))}>
            Copy for the provider
          </ActionButton>
        );
      case 'provider-refund': {
        const { refund } = action;
        return (
          <>
            <ActionButton onAct={() => act(() => copy(forProvider(refund)))}>Copy for the provider</ActionButton>
            {refund.state === 'not requested' && (
              <ActionButton onAct={() => act(() => post(`${pathOf(refund)}/requested`))}>I have asked</ActionButton>
            )}
            <Button type="primary" onClick={() => setDialog({ kind: 'provider-refund', refund })}>
              Record the amount…
            </Button>
          </>
        );
      }
      case 'price': {
        const { listingId, approve, publish, options } = action;
        return (
          <>
            <Button onClick={() => setDialog({ kind: 'price', options })}>
              Set the price…
            </Button>
            <Button type={approve || publish ? 'default' : 'primary'} onClick={() => go('listings', listingId)}>
              Open the listing
            </Button>
            {approve && (
              <ActionButton type="primary" onAct={() => act(() => post('price-changes/approve', { prices: [approve] }), 'Published')}>
                Approve
              </ActionButton>
            )}
            {publish && (
              <ActionButton type="primary" onAct={() => act(() => post(`listings/${publish}/publish`))}>
                Publish again
              </ActionButton>
            )}
          </>
        );
      }
      case 'sync-products':
        return (
          <ActionButton type="primary" onAct={() => act(() => post('products/sync'), 'It can be read again')}>
            Try again
          </ActionButton>
        );
      case 'retry-event':
        return (
          <>
            <ActionButton onAct={() => act(() => post(`events/${action.eventId}/ignore`))}>Ignore it</ActionButton>
            <ActionButton type="primary" onAct={() => act(() => post(`events/${action.eventId}/retry`), 'It will be tried again in a moment')}>
              Try again
            </ActionButton>
          </>
        );
      case 'authorize-shop':
        return (
          <ActionButton
            type="primary"
            onAct={async () => {
              location.href = (await post<{ url: string }>(`shops/${action.shopId}/authorize`)).url;
            }}
          >
            Authorize…
          </ActionButton>
        );
      case 'poll-shop':
        return (
          <ActionButton type="primary" onAct={() => act(() => post(`shops/${action.shopId}/poll`), 'It answers again')}>
            Try again
          </ActionButton>
        );
    }
  }
}
