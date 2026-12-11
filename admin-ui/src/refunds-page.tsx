import { Alert, Flex, Table, Tabs, Typography } from 'antd';
import { useState } from 'react';
import type { RefundDetail, RefundList } from '../../src/admin/api.js';
import { useLoad } from './client.js';
import { OrderLink, ringgit, time } from './format.js';
import { ProviderRefunds } from './provider-refunds.js';
import { RefundDrawer, RefundStatusTag } from './refund-drawer.js';
import { go } from './route.js';

export function RefundsPage({ id }: { id: string | undefined }) {
  const [tab, setTab] = useState('waiting');
  const [page, setPage] = useState(1);
  const list = useLoad<RefundList>(tab === 'provider' ? null : `refunds?show=${tab}&page=${page}`);

  return (
    <Flex vertical gap={8}>
      <Typography.Title level={3} style={{ margin: 0 }}>
        Refunds
      </Typography.Title>
      <Tabs
        activeKey={tab}
        onChange={(key) => {
          setTab(key);
          setPage(1);
        }}
        items={[
          { key: 'waiting', label: 'To decide' },
          { key: 'all', label: 'All' },
          { key: 'provider', label: 'From the provider' },
        ]}
      />
      {tab === 'provider' ? (
        <ProviderRefunds />
      ) : (
        <>
          {list.error && <Alert type="error" title={list.error} showIcon />}
          <Table<RefundDetail>
            rowKey="id"
            size="middle"
            loading={list.loading}
            dataSource={list.data?.refunds ?? []}
            scroll={{ x: 'max-content' }}
            locale={{ emptyText: tab === 'waiting' ? 'No refund waits for anybody' : 'No refunds yet' }}
            pagination={{ current: page, pageSize: 20, total: list.data?.total ?? 0, showSizeChanger: false, hideOnSinglePage: true, onChange: setPage }}
            columns={[
              { title: 'Order', render: (_, refund) => <OrderLink order={refund.order} /> },
              { title: 'Requested (Malaysia)', render: (_, refund) => time(refund.requestedAt) },
              { title: 'eSIMs', render: (_, refund) => refund.cards.map((card) => card.label).join(', ') || '–' },
              { title: 'Status', render: (_, refund) => <RefundStatusTag refund={refund} /> },
              { title: 'Buyer Refund', align: 'right', render: (_, refund) => buyerRefund(refund) },
              { title: '', render: (_, refund) => <Typography.Link onClick={() => go('refunds', refund.id)}>Open</Typography.Link> },
            ]}
          />
        </>
      )}
      <RefundDrawer id={id} onClose={() => go('refunds')} onChanged={list.reload} />
    </Flex>
  );
}

/** What the platform says in all, or what we gave back for each eSIM. */
function buyerRefund(refund: RefundDetail): string {
  if (refund.totalMyr) return ringgit(refund.totalMyr);
  return refund.cards.flatMap((card) => card.buyerRefundMyr ?? []).map(ringgit).join(', ') || '–';
}
