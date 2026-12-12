import { Alert, Tabs, Button } from 'antd';
import { ChevronRight } from 'lucide-react';
import { DataTable, rowLink } from './data-table.js';
import { Heading, Count } from './ui.js';
import { useState } from 'react';
import type { RefundDetail, RefundList } from '../../src/admin/api.js';
import { useLoad } from './client.js';
import { OrderLink, ringgit, time, ShopTag } from './format.js';
import { ProviderRefunds } from './provider-refunds.js';
import { RefundDrawer, RefundStatusTag } from './refund-drawer.js';
import { go } from './route.js';

export function RefundsPage({ id }: { id: string | undefined }) {
  const [tab, setTab] = useState('waiting');
  const [page, setPage] = useState(1);
  const list = useLoad<RefundList>(tab === 'provider' ? null : `refunds?show=${tab}&page=${page}`);

  return (
    <>
      <Heading title="Refunds" />
      <Tabs
        activeKey={tab}
        onChange={(key) => {
          setTab(key);
          setPage(1);
        }}
        items={[
          { key: 'waiting', label: <>To decide {tab === 'waiting' && list.data && <Count>{list.data.total}</Count>}</> },
          { key: 'all', label: 'All refunds' },
          { key: 'provider', label: 'From provider' },
        ]}
      />
      {tab === 'provider' ? (
        <ProviderRefunds />
      ) : (
        <>
          {list.error && <Alert type="error" title={list.error} showIcon />}
          <DataTable<RefundDetail>
            onRow={(refund) => rowLink(() => go('refunds', refund.id))}
            rowKey="id"
            size="middle"
            loading={list.loading}
            dataSource={list.data?.refunds ?? []}

            locale={{ emptyText: tab === 'waiting' ? 'No refunds waiting for review' : 'No refunds yet' }}
            pagination={{
              current: page,
              pageSize: 20,
              total: list.data?.total ?? 0,
              showSizeChanger: false,
              hideOnSinglePage: true,
              onChange: setPage,
            }}
            columns={[
              { title: 'Order', render: (_, refund) => <OrderLink order={refund.order} /> },
              { title: 'Shop', render: (_, refund) => <ShopTag shop={refund.order} /> },
              { title: 'Requested (MYT)', render: (_, refund) => time(refund.requestedAt) },
              { title: 'eSIMs', render: (_, refund) => refund.cards.map((card) => card.label).join(', ') || '–' },
              { title: 'Status', render: (_, refund) => <RefundStatusTag refund={refund} /> },
              { title: 'Buyer refund', align: 'right', render: (_, refund) => buyerRefund(refund) },
              {
                title: '',
                render: (_, refund) => (
                  <div className="actions">
                    <Button size="small" onClick={() => go('refunds', refund.id)}>
                      {refund.needs ? 'Review' : 'Details'} <ChevronRight size={14} />
                    </Button>
                  </div>
                ),
              },
            ]}
          />
        </>
      )}
      <RefundDrawer id={id} onClose={() => go('refunds')} onChanged={list.reload} />
    </>
  );
}

/** What the platform says in all, or what we gave back for each eSIM. */
function buyerRefund(refund: RefundDetail): string {
  if (refund.totalMyr) return ringgit(refund.totalMyr);
  return (
    refund.cards
      .flatMap((card) => card.buyerRefundMyr ?? [])
      .map(ringgit)
      .join(', ') || '–'
  );
}
