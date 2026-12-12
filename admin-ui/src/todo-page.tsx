import { Alert, App, Button, Dropdown, Empty, Select, Skeleton, type MenuProps } from 'antd';
import {
  ArrowDownUp,
  ArrowUpRight,
  ChevronDown,
  Clock3,
  Ellipsis,
  FileText,
  HandCoins,
  KeyRound,
  ListChecks,
  MailCheck,
  PackageOpen,
  RefreshCw,
  RotateCcw,
  Search,
  ShoppingBag,
  Store,
  Tags,
  Wallet,
} from 'lucide-react';
import { useState } from 'react';
import type { ProviderRefundDetail, ShopOption, TodoAction, TodoEntry } from '../../src/admin/api.js';
import { copy, useAct } from './act.js';
import { post, useLoad, type Loaded } from './client.js';
import { OpenRefundDialog, PriceDialog, ProductDialog, ProviderRefundDialog } from './dialogs.js';
import { ago, ShopTag, ChannelLabel } from './format.js';
import { forProvider, pathOf } from './provider-refunds.js';
import { go } from './route.js';
import { Count, Heading } from './ui.js';
import './todo.css';

const sections = [
  ['buyer', 'Buyers waiting', Clock3],
  ['money', 'Money at risk', Wallet],
  ['other', 'Other tasks', ListChecks],
] as const;

const icons = {
  'purchase-failed': ShoppingBag,
  'result-unknown': Search,
  'pick-product': PackageOpen,
  'mark-reviewed': FileText,
  'open-order': ShoppingBag,
  'open-refund': RotateCcw,
  'contact-provider': MailCheck,
  'provider-refund': HandCoins,
  price: Tags,
  'sync-products': RefreshCw,
  'retry-event': MailCheck,
  'authorize-shop': KeyRound,
  'poll-shop': Store,
} satisfies Record<TodoAction['kind'], typeof Store>;

const shopOf = (entry: TodoEntry) => entry.order?.shopCode ?? entry.shopCode;

export function TodoPage({ todo }: { todo: Loaded<TodoEntry[]> }) {
  const { data: entries, error, reload } = todo;
  const shops = useLoad<ShopOption[]>('shops');
  const [shop, setShop] = useState('');
  const [newest, setNewest] = useState(false);
  const [collapsed, setCollapsed] = useState<Partial<Record<TodoEntry['urgency'], boolean>>>({});
  const rows = entries?.filter((entry) => !shop || shopOf(entry) === shop) ?? [];
  if (newest) rows.reverse();
  return (
    <>
      <Heading title="To-do">
        <Select
          aria-label="Shop"
          className="shop-filter"
          prefix={<Store size={16} />}
          value={shop}
          onChange={setShop}
          options={[{ value: '', label: 'All shops' }, ...(shops.data ?? []).map((s) => ({ value: s.code, label: s.name }))]}
        />
        <Button icon={<ArrowDownUp size={15} />} onClick={() => setNewest(!newest)}>
          {newest ? 'Newest first' : 'Oldest first'}
        </Button>
      </Heading>
      {(error || shops.error) && (
        <Alert
          type="error"
          title={error ?? shops.error}
          action={<Button onClick={() => void Promise.all([reload(), shops.reload()])}>Try again</Button>}
          showIcon
        />
      )}
      {!entries && !error && <Skeleton active paragraph={{ rows: 6 }} />}
      {entries && !rows.length && !error && (
        <div className="panel empty-queue">
          <Empty description="Nothing needs your attention right now">
            {shop && <Button onClick={() => setShop('')}>Show all shops</Button>}
          </Empty>
        </div>
      )}
      {sections.map(([key, title, Icon]) => {
        const group = rows.filter((entry) => entry.urgency === key);
        if (!group.length) return null;
        return (
          <section className="task-group" key={key}>
            <h2>
              <button
                className="group-title"
                aria-expanded={!collapsed[key]}
                onClick={() => setCollapsed({ ...collapsed, [key]: !collapsed[key] })}
              >
                <Icon className={key} size={19} />
                {title}
                <Count>{group.length}</Count>
                <ChevronDown size={16} />
              </button>
            </h2>
            {!collapsed[key] && (
              <div className="panel">
                {group.map((entry) => {
                  const Symbol = icons[entry.action.kind];
                  const current = shops.data?.find((s) => s.code === shopOf(entry));
                  return (
                    <article className="task" key={entry.id}>
                      <div className="issue">
                        <span className="symbol">
                          <Symbol size={19} />
                        </span>
                        <div>
                          <strong>{entry.title}</strong>
                          <p>{entry.detail}</p>
                        </div>
                      </div>
                      <div className="source">
                        {entry.order ? (
                          <>
                            <ShopTag shop={entry.order} />
                            <a href={`#/orders/${entry.order.id}`}>
                              {entry.order.externalOrderId}
                              <ArrowUpRight size={12} />
                            </a>
                          </>
                        ) : current ? (
                          <ChannelLabel channel={current.channel} code={current.code} />
                        ) : (
                          entry.shopCode
                        )}
                        {entry.action.kind === 'price' && (
                          <a href={`#/listings/${entry.action.listingId}`}>
                            Open listing <ArrowUpRight size={12} />
                          </a>
                        )}
                      </div>
                      {entry.since ? <time dateTime={entry.since}>{ago(entry.since)}</time> : <span />}
                      <Remedies entry={entry} reload={reload} />
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        );
      })}
    </>
  );
}

type Dialog =
  | { kind: 'product'; title: string; path: string }
  | { kind: 'refund'; orderId: string; cardId: string }
  | { kind: 'provider-refund'; refund: ProviderRefundDetail }
  | { kind: 'price'; options: { variationId: string; sku: string; priceMyr: string }[] };

type Command = { label: string; run: () => unknown };

function Remedies({ entry, reload }: { entry: TodoEntry; reload: () => Promise<void> }) {
  const { modal } = App.useApp();
  const [dialog, setDialog] = useState<Dialog>();
  const [busy, setBusy] = useState(false);
  const act = useAct(reload);
  const { action, order } = entry;
  const close = () => setDialog(undefined);
  const extra: Command[] = [];
  const command = (label: string, run: Command['run']) => ({ label, run });
  const send = (path: string, message?: string) => () => act(() => post(path), message);
  const primary = commands();
  if (order && action.kind !== 'open-order' && action.kind !== 'mark-reviewed')
    extra.push(command('Open order', () => go('orders', order.id)));
  async function run(cmd: Command) {
    if (busy) return;
    setBusy(true);
    try {
      await cmd.run();
    } finally {
      setBusy(false);
    }
  }
  const items: MenuProps['items'] = extra.map((cmd, index) => ({ key: index, label: cmd.label, onClick: () => void run(cmd) }));
  return (
    <div className="actions">
      <Button type={entry.urgency === 'buyer' ? 'primary' : 'default'} loading={busy} onClick={() => void run(primary)}>
        {primary.label}
      </Button>
      {items.length ? (
        <Dropdown menu={{ items }} trigger={['click']} disabled={busy} placement="bottomRight">
          <Button type="text" aria-label={`More actions for ${entry.title}`} icon={<Ellipsis size={18} />} />
        </Dropdown>
      ) : (
        <span className="menu-space" />
      )}
      {dialog?.kind === 'product' && <ProductDialog {...dialog} onClose={close} reload={reload} />}
      {dialog?.kind === 'refund' && <OpenRefundDialog {...dialog} onClose={close} reload={reload} />}
      {dialog?.kind === 'provider-refund' && <ProviderRefundDialog {...dialog} onClose={close} reload={reload} />}
      {dialog?.kind === 'price' && <PriceDialog {...dialog} onClose={close} reload={reload} />}
    </div>
  );

  function commands(): Command {
    switch (action.kind) {
      case 'purchase-failed': {
        const path = `cards/${action.cardId}/retry`;
        extra.push(command('Choose another plan', () => setDialog({ kind: 'product', title: 'Choose a product', path })));
        if (action.lowBalance)
          extra.push(
            command('Retry all after top-up', () =>
              act(async () => {
                const { retried } = await post<{ retried: number }>('cards/retry-after-top-up');
                return `Queued ${retried} for purchase`;
              }),
            ),
          );
        if (action.canRefund && order)
          extra.push(command('Open refund', () => setDialog({ kind: 'refund', orderId: order.id, cardId: action.cardId })));
        return command('Buy again', send(path, 'Purchase queued'));
      }
      case 'result-unknown':
        extra.push(
          command('Confirm not bought', () =>
            modal.confirm({
              title: 'Did you check with the provider?',
              content: 'If it was already bought, ordering again will cost us a second eSIM.',
              okText: 'It was not bought',
              onOk: send(`attempts/${action.attemptId}/not-bought`),
            }),
          ),
        );
        return command('Look up order', () =>
          act(async () => {
            const { result } = await post<{ result: string }>(`attempts/${action.attemptId}/look-up`);
            if (result !== 'found') throw new Error('The provider does not know this order');
            return 'The provider has the order. The eSIM may still be on its way.';
          }),
        );
      case 'pick-product':
        return command('Pick product', () =>
          setDialog({ kind: 'product', title: 'Choose a product', path: `items/${action.itemId}/product` }),
        );
      case 'mark-reviewed':
        extra.push(command('Mark reviewed', send(`orders/${action.orderId}/reviewed`, 'Marked as reviewed')));
        return command('Open order', () => go('orders', action.orderId));
      case 'open-order':
        return command('Open order', () => go('orders', action.orderId));
      case 'open-refund':
        return command('Review refund', () => go('refunds', action.refundId));
      case 'contact-provider':
        return command('Copy for provider', () => act(() => copy(forProvider(action))));
      case 'provider-refund': {
        const { refund } = action;
        extra.push(command('Copy for provider', () => act(() => copy(forProvider(refund)))));
        if (refund.state === 'not requested')
          extra.push(command('Mark requested', send(`${pathOf(refund)}/requested`, 'Marked as requested')));
        return command('Record amount', () => setDialog({ kind: 'provider-refund', refund }));
      }
      case 'price': {
        const { listingId, approve, publish, options } = action;
        const open = command('Open listing', () => go('listings', listingId));
        const setPrice = command('Set price', () => setDialog({ kind: 'price', options }));
        if (!publish && !approve && options.length === 1) {
          extra.push(open);
          return setPrice;
        }
        if (options.length) extra.push(setPrice);
        if (approve)
          extra.push(
            command('Approve price', () =>
              modal.confirm({
                title: `Publish at RM ${approve.priceMyr}?`,
                content: entry.detail,
                okText: 'Approve and publish',
                onOk: () => act(() => post('price-changes/approve', { prices: [approve] }), 'Published'),
              }),
            ),
          );
        if (publish) {
          extra.push(open);
          return command('Publish again', send(`listings/${publish}/publish`, 'Published'));
        }
        return command('Review prices', open.run);
      }
      case 'sync-products':
        return command('Try again', send('products/sync', 'Products synced'));
      case 'retry-event':
        extra.push(command('Ignore event', send(`events/${action.eventId}/ignore`)));
        return command('Try again', send(`events/${action.eventId}/retry`, 'Retry queued'));
      case 'authorize-shop':
        return command('Authorize', () =>
          act(async () => {
            location.href = (await post<{ url: string }>(`shops/${action.shopId}/authorize`)).url;
          }),
        );
      case 'poll-shop':
        return command('Try again', send(`shops/${action.shopId}/poll`, 'Shop connected'));
    }
  }
}
