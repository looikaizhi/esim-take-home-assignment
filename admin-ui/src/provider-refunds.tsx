import { Alert, Button, Flex, Segmented, Typography } from 'antd';
import { DataTable } from './data-table.js';
import { useState } from 'react';
import type { ProviderRefundDetail, ProviderRefundState } from '../../src/admin/api.js';
import { ActionButton, copy, useAct } from './act.js';
import { post, useLoad } from './client.js';
import { ProviderRefundDialog } from './dialogs.js';
import { Copyable, OrderLink, ShopTag } from './format.js';

/** What the provider needs to find an eSIM. */
export function forProvider({ providerOrderNo, iccid }: { providerOrderNo: string | null; iccid: string | null }): string {
  return [providerOrderNo && `Order ${providerOrderNo}`, iccid && `ICCID ${iccid}`].filter(Boolean).join(', ');
}

/** Where the server keeps it. */
export const pathOf = (refund: ProviderRefundDetail) => `${refund.kind === 'extra' ? 'extra-esims' : 'provider-refunds'}/${refund.id}`;

const states: { value: ProviderRefundState; label: string; empty: string }[] = [
  { value: 'not requested', label: 'Not requested', empty: 'Nothing to ask the provider for' },
  { value: 'waiting', label: 'Waiting', empty: 'The provider owes no answer' },
  { value: 'recorded', label: 'Recorded', empty: 'Nothing recorded yet' },
];

/** The provider has no refund API: an admin asks by hand, and records what came back. */
export function ProviderRefunds() {
  const { data, error, loading, reload } = useLoad<ProviderRefundDetail[]>('provider-refunds');
  const [state, setState] = useState<ProviderRefundState>('not requested');
  const [recording, setRecording] = useState<ProviderRefundDetail>();
  const act = useAct(reload);
  const rows = data?.filter((row) => row.state === state) ?? [];
  const request = rows.map((row) => `${forProvider(row)}, cost USD ${row.costUsd}`).join('\n');

  return (
    <Flex vertical gap={16}>
      <Typography.Text type="secondary">
        Contact the provider to void each eSIM and recover its cost. Record the amount received in USD.
      </Typography.Text>
      <Flex className="toolbar provider-tools" justify="space-between" gap={16} wrap>
        <Segmented
          value={state}
          onChange={setState}
          options={states.map(({ value, label }) => ({
            value,
            label: `${label} (${data?.filter((row) => row.state === value).length ?? 0})`,
          }))}
        />
        {rows.length > 0 && state !== 'recorded' && (
          <ActionButton onAct={() => act(() => copy(request))}>Copy all {rows.length} for the provider</ActionButton>
        )}
      </Flex>
      {error && <Alert type="error" title={error} showIcon />}
      <DataTable<ProviderRefundDetail>
        rowKey="id"
        size="middle"
        loading={loading}
        pagination={{ pageSize: 20, hideOnSinglePage: true }}

        dataSource={rows}
        locale={{ emptyText: states.find((s) => s.value === state)!.empty }}
        columns={[
          {
            title: 'Order',
            render: (_, row) => (
              <div>
                <OrderLink order={row.order} />
                <div>
                  <ShopTag shop={row.order} />
                </div>
              </div>
            ),
          },
          {
            title: 'eSIM',
            render: (_, row) => (
              <>
                <div>{row.kind === 'extra' ? `${row.label}, an extra one` : row.label}</div>
                <Typography.Text type="secondary">{row.plan}</Typography.Text>
              </>
            ),
          },
          { title: 'Provider order', render: (_, row) => <Copyable text={row.providerOrderNo} /> },
          { title: 'ICCID', render: (_, row) => <Copyable text={row.iccid} /> },
          { title: 'Cost', align: 'right', render: (_, row) => `USD ${row.costUsd}` },
          ...(state === 'recorded'
            ? [{ title: 'Given back', align: 'right' as const, render: (_: unknown, row: ProviderRefundDetail) => `USD ${row.amountUsd}` }]
            : []),
          {
            title: '',

            render: (_, row) => (
              <div className="actions">
                {row.state === 'not requested' && (
                  <ActionButton size="small" onAct={() => act(() => post(`${pathOf(row)}/requested`))}>
                    Mark requested
                  </ActionButton>
                )}
                <Button size="small" type={row.state === 'recorded' ? 'default' : 'primary'} onClick={() => setRecording(row)}>
                  {row.state === 'recorded' ? 'Correct…' : 'Record amount'}
                </Button>
              </div>
            ),
          },
        ]}
      />
      {recording && <ProviderRefundDialog refund={recording} onClose={() => setRecording(undefined)} reload={reload} />}
    </Flex>
  );
}
