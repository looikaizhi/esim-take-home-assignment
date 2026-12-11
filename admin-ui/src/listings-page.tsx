import { Alert, Button, Drawer, Flex, Popconfirm, Segmented, Space, Spin, Switch, Table, Tabs, Tag, Tooltip, Typography } from 'antd';
import { useState } from 'react';
import type { ListingDetail, ListingSummary, OptionDetail, PriceChange, ShopOption } from '../../src/admin/api.js';
import { ActionButton, useAct } from './act.js';
import { post, useLoad } from './client.js';
import { PriceDialog } from './dialogs.js';
import { ringgit, ShopTag } from './format.js';
import { go } from './route.js';

export function ListingsPage({ id }: { id: string | undefined }) {
  const [tab, setTab] = useState('listings');
  const [shop, setShop] = useState<string>();
  const shops = useLoad<ShopOption[]>('shops');
  const shown = shop ?? shops.data?.[0]?.code;
  const listings = useLoad<ListingSummary[]>(shown ? `listings?shop=${shown}` : null);
  const changes = useLoad<PriceChange[]>('price-changes');
  const reload = async () => {
    await Promise.all([listings.reload(), changes.reload()]);
  };

  return (
    <Flex vertical gap={8}>
      <Typography.Title level={3} style={{ margin: 0 }}>
        Listings
      </Typography.Title>
      <Tabs
        activeKey={tab}
        onChange={setTab}
        items={[
          { key: 'listings', label: 'All listings' },
          { key: 'changes', label: `Price changes to approve (${changes.data?.length ?? 0})` },
        ]}
      />
      {tab === 'changes' ? (
        <PriceChanges changes={changes.data} loading={changes.loading} error={changes.error} reload={reload} />
      ) : (
        <Listings shops={shops.data} shop={shown} onShop={setShop} listings={listings.data} loading={listings.loading} error={shops.error ?? listings.error} />
      )}
      <ListingDrawer id={id} onChanged={reload} />
    </Flex>
  );
}

interface ListingsProps {
  shops: ShopOption[] | undefined;
  shop: string | undefined;
  onShop: (code: string) => void;
  listings: ListingSummary[] | undefined;
  loading: boolean;
  error: string | undefined;
}

function Listings({ shops, shop, onShop, listings, loading, error }: ListingsProps) {
  const [onlyTrouble, setOnlyTrouble] = useState(false);
  const rows = listings?.filter((listing) => !onlyTrouble || hasTrouble(listing)) ?? [];
  return (
    <Flex vertical gap={16}>
      <Flex justify="space-between" align="center" gap={16} wrap>
        <Segmented value={shop} onChange={onShop} options={shops?.map(({ code, name }) => ({ value: code, label: name })) ?? []} />
        <Space>
          <Switch size="small" checked={onlyTrouble} onChange={setOnlyTrouble} />
          Only those that need a look
        </Space>
      </Flex>
      {error && <Alert type="error" title={error} showIcon />}
      <Table<ListingSummary>
        rowKey="id"
        size="middle"
        loading={loading}
        pagination={{ pageSize: 50, hideOnSinglePage: true }}
        scroll={{ x: 'max-content' }}
        dataSource={rows}
        locale={{ emptyText: onlyTrouble ? 'Every listing of this shop is fine' : 'This shop has no listings' }}
        columns={[
          {
            title: 'Listing',
            render: (_, listing) => (
              <>
                <Typography.Link onClick={() => go('listings', listing.id)}>{listing.title}</Typography.Link>
                <div>
                  <Typography.Text type="secondary">{listing.code}</Typography.Text>
                </div>
              </>
            ),
          },
          { title: 'Options', align: 'right', render: (_, listing) => listing.optionCount },
          { title: 'Buyers see', align: 'right', render: (_, listing) => priceRange(listing) },
          { title: 'State', render: (_, listing) => <ListingTags listing={listing} /> },
        ]}
      />
    </Flex>
  );
}

const hasTrouble = (listing: ListingSummary) =>
  listing.paused || listing.needApproval > 0 || listing.pushErrors > 0 || listing.belowCost > 0;

function priceRange({ lowestMyr, highestMyr }: ListingSummary): string {
  if (!lowestMyr || !highestMyr) return '–';
  return lowestMyr === highestMyr ? ringgit(lowestMyr) : `${ringgit(lowestMyr)} – ${highestMyr}`;
}

function ListingTags({ listing }: { listing: ListingSummary }) {
  if (!hasTrouble(listing)) return <Tag color="success">Fine</Tag>;
  return (
    <Space size={4} wrap>
      {listing.paused && <Tag color="error">Paused</Tag>}
      {listing.needApproval > 0 && <Tag color="warning">{listing.needApproval} to approve</Tag>}
      {listing.pushErrors > 0 && <Tag color="error">{listing.pushErrors} not published</Tag>}
      {listing.belowCost > 0 && <Tag color="error">{listing.belowCost} below cost</Tag>}
    </Space>
  );
}

function ListingDrawer({ id, onChanged }: { id: string | undefined; onChanged: () => Promise<void> }) {
  const { data: listing, error, reload } = useLoad<ListingDetail>(id ? `listings/${id}` : null);
  const refresh = async () => {
    await Promise.all([reload(), onChanged()]);
  };
  return (
    <Drawer
      open={id !== undefined}
      size="min(960px, 100vw)"
      title={listing && <Space wrap>{listing.title}<ShopTag shop={listing} /></Space>}
      onClose={() => go('listings')}
    >
      {error && <Alert type="error" title={error} showIcon />}
      {!listing && !error && <Spin />}
      {listing && <Listing listing={listing} reload={refresh} />}
    </Drawer>
  );
}

function Listing({ listing, reload }: { listing: ListingDetail; reload: () => Promise<void> }) {
  const [setting, setSetting] = useState<OptionDetail>();
  const act = useAct(reload);
  const failed = listing.options.find((option) => option.pushError);
  const waiting = listing.options.filter((option) => option.needsApproval);
  return (
    <Flex vertical gap={16}>
      {listing.problem && (
        <Alert
          type="error"
          showIcon
          title="Nothing of this listing is published until its prices are within the limit"
          description={listing.problem}
        />
      )}
      {failed && (
        <Alert
          type="error"
          showIcon
          title="The last change could not be published"
          description={`${failed.pushError}.${listing.problem ? '' : ' We try again every minute.'}`}
          action={
            <ActionButton size="small" onAct={() => act(() => post(`listings/${listing.id}/publish`), 'Published')}>
              Publish again
            </ActionButton>
          }
        />
      )}
      {waiting.length > 1 && (
        <Alert
          type="warning"
          showIcon
          title={`${waiting.length} prices wait for approval`}
          description="Their costs changed, and move them by more than 20%. Look at each target price below first."
          action={
            <ActionButton size="small" onAct={() => act(() => post('price-changes/approve', { prices: waiting.map(seen) }), 'Published')}>
              Approve all {waiting.length}
            </ActionButton>
          }
        />
      )}
      <Table<OptionDetail>
        rowKey="variationId"
        size="small"
        pagination={{ pageSize: 60, hideOnSinglePage: true, showSizeChanger: false }}
        scroll={{ x: 'max-content' }}
        dataSource={listing.options}
        columns={[
          {
            title: 'Option',
            render: (_, option) => (
              <>
                <div>{`${option.data}, ${option.days} ${option.days === 1 ? 'day' : 'days'}`}</div>
                <Typography.Text type="secondary">{option.sku}</Typography.Text>
              </>
            ),
          },
          { title: 'Cost', align: 'right', render: (_, option) => ringgit(option.costMyr) },
          {
            title: 'Target price',
            align: 'right',
            render: (_, option) => (
              <>
                <div>{ringgit(option.targetMyr)}</div>
                {option.overrideMyr && <Typography.Text type="secondary">set by hand, not {option.defaultMyr}</Typography.Text>}
              </>
            ),
          },
          {
            title: 'Buyers see',
            align: 'right',
            render: (_, option) => (
              <Typography.Text strong type={option.publishedMyr === option.targetMyr ? undefined : 'warning'}>
                {option.publishedMyr ? ringgit(option.publishedMyr) : '–'}
              </Typography.Text>
            ),
          },
          { title: 'State', render: (_, option) => <OptionTags option={option} /> },
          {
            title: '',
            fixed: 'right',
            render: (_, option) => (
              <Space size={4}>
                {option.overrideMyr && (
                  <Popconfirm
                    title={`Go back to RM ${option.defaultMyr}?`}
                    okText="Use the default price"
                    onConfirm={() => act(() => post(`variations/${option.variationId}/price`, { priceMyr: null }), 'It has its default price again')}
                  >
                    <Button size="small">Default price</Button>
                  </Popconfirm>
                )}
                <Button size="small" onClick={() => setSetting(option)}>
                  Set price…
                </Button>
                {option.needsApproval && (
                  <ActionButton
                    size="small"
                    type="primary"
                    onAct={() => act(() => post('price-changes/approve', { prices: [seen(option)] }), 'Published')}
                  >
                    Approve
                  </ActionButton>
                )}
              </Space>
            ),
          },
        ]}
      />
      {setting && (
        <PriceDialog
          options={[{ variationId: setting.variationId, sku: setting.sku, priceMyr: setting.targetMyr }]}
          onClose={() => setSetting(undefined)}
          reload={reload}
        />
      )}
    </Flex>
  );
}

/** The price an admin approves is the one they saw. */
const seen = ({ variationId, targetMyr }: OptionDetail) => ({ variationId, priceMyr: targetMyr });

const states: Record<OptionDetail['state'], [string, string, string]> = {
  published: ['success', 'Published', 'Buyers see the target price'],
  'to-publish': ['processing', 'Being published', 'Within a minute'],
  'needs-approval': ['warning', 'Waits for approval', 'Its cost changed, and moves the price by more than 20%. Buyers see the old price until you approve'],
  'push-error': ['error', 'Not published', ''],
  paused: ['error', 'Paused', "The listing's prices would break its channel's limit"],
};

function OptionTags({ option }: { option: OptionDetail }) {
  const [color, text, why] = states[option.state];
  return (
    <Space size={4} wrap>
      <Tooltip title={option.state === 'push-error' ? option.pushError : why}>
        <Tag color={color}>{text}</Tag>
      </Tooltip>
      {option.state === 'paused' && option.needsApproval && <Tag color="warning">Waits for approval</Tag>}
      {option.belowCost && (
        <Tooltip title="What is left after the channel's fee is less than the eSIM costs">
          <Tag color="error">Below cost</Tag>
        </Tooltip>
      )}
      {!option.onSale && (
        <Tooltip title="The provider does not sell it any more">
          <Tag>Out of stock</Tag>
        </Tooltip>
      )}
    </Space>
  );
}

interface PriceChangesProps {
  changes: PriceChange[] | undefined;
  loading: boolean;
  error: string | undefined;
  reload: () => Promise<void>;
}

/** Cost changes too large to be published by themselves: a mistake of the provider's must not become our price. */
function PriceChanges({ changes, loading, error, reload }: PriceChangesProps) {
  const [picked, setPicked] = useState<string[]>([]);
  const act = useAct(async () => {
    setPicked([]);
    await reload();
  });
  const prices = changes?.filter((change) => picked.includes(change.variationId)).map(({ variationId, newMyr }) => ({ variationId, priceMyr: newMyr })) ?? [];
  return (
    <Flex vertical gap={16}>
      <Flex justify="space-between" align="center" gap={16} wrap>
        <Typography.Text type="secondary">Costs changed so much that these prices move by more than 20%. Buyers see the old ones until you approve.</Typography.Text>
        <ActionButton
          type="primary"
          disabled={prices.length === 0}
          onAct={() => act(() => post('price-changes/approve', { prices }), `${prices.length} published`)}
        >
          Approve {prices.length === 0 ? 'those picked' : prices.length}
        </ActionButton>
      </Flex>
      {error && <Alert type="error" title={error} showIcon />}
      <Table<PriceChange>
        rowKey="variationId"
        size="middle"
        loading={loading}
        pagination={{ pageSize: 50, hideOnSinglePage: true, showSizeChanger: false }}
        scroll={{ x: 'max-content' }}
        dataSource={changes ?? []}
        locale={{ emptyText: 'No price waits for approval' }}
        rowSelection={{
          selectedRowKeys: prices.map((price) => price.variationId),
          preserveSelectedRowKeys: true,
          onChange: (keys) => setPicked(keys as string[]),
          selections: [{ key: 'all', text: 'All pages', onSelect: () => setPicked(changes?.map((change) => change.variationId) ?? []) }],
        }}
        columns={[
          {
            title: 'Option',
            render: (_, change) => (
              <>
                <Space size={4} wrap>
                  <Typography.Link onClick={() => go('listings', change.listingId)}>{change.title}</Typography.Link>
                  <ShopTag shop={change} />
                </Space>
                <div>
                  <Typography.Text type="secondary">{change.sku}</Typography.Text>
                </div>
              </>
            ),
          },
          { title: 'Buyers see', align: 'right', render: (_, change) => ringgit(change.publishedMyr) },
          { title: 'New price', align: 'right', render: (_, change) => <Typography.Text strong>{ringgit(change.newMyr)}</Typography.Text> },
          {
            title: 'Change',
            align: 'right',
            render: (_, change) => <Typography.Text type={change.change.startsWith('-') ? 'danger' : undefined}>{change.change}</Typography.Text>,
          },
        ]}
      />
    </Flex>
  );
}
