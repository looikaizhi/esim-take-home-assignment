import { Alert, Button, Flex, Input, Space, Table, Typography } from 'antd';
import { useState } from 'react';
import type { ReportPage as Report, ReportRow } from '../../src/admin/api.js';
import { useLoad } from './client.js';
import { channels, Profit } from './format.js';

interface Days {
  from: string;
  to: string;
}

/** A day in Malaysia, such as 2026-01-31: today, or so many days from it. */
function day(offset = 0): string {
  return new Date(Date.now() + 8 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
}
/** The month that many months from this one, whole. */
function month(offset: number): Days {
  const [year, number] = day().split('-').map(Number) as [number, number, number];
  const at = (months: number, date: number) => new Date(Date.UTC(year, number - 1 + months, date)).toISOString().slice(0, 10);
  return { from: at(offset, 1), to: at(offset + 1, 0) };
}

const presets: { label: string; days: () => Days }[] = [
  { label: 'This month', days: () => month(0) },
  { label: 'Last month', days: () => month(-1) },
  { label: 'Last 90 days', days: () => ({ from: day(-89), to: day() }) },
];
const types = { DAILY_PACK: 'Day pass', DATA_PACK: 'Data plan' } as const;

export function ReportPage() {
  const [days, setDays] = useState(() => month(0));
  const whole = days.from !== '' && days.to !== '';
  const { data, error, loading } = useLoad<Report>(whole ? `report?from=${days.from}&to=${days.to}` : null);

  return (
    <Flex vertical gap={16}>
      <Flex justify="space-between" align="center" gap={16} wrap>
        <Typography.Title level={3} style={{ margin: 0 }}>
          Report
        </Typography.Title>
        <Space wrap>
          {presets.map((preset) => (
            <Button key={preset.label} size="small" onClick={() => setDays(preset.days())}>
              {preset.label}
            </Button>
          ))}
          <Input type="date" aria-label="From" value={days.from} onChange={({ target }) => setDays({ ...days, from: target.value })} style={{ width: 150 }} />
          to
          <Input type="date" aria-label="To" value={days.to} onChange={({ target }) => setDays({ ...days, to: target.value })} style={{ width: 150 }} />
        </Space>
      </Flex>
      <Alert
        type="info"
        showIcon
        title="Figures of past days can still change"
        description="An order counts on the day it was placed, in Malaysia, and a refund counts back to that day. Rows marked estimated hold orders whose money has not all come yet."
      />
      {error && <Alert type="error" title={error} showIcon />}
      <Table<ReportRow>
        rowKey={({ channel, destination, type }) => `${channel} ${destination} ${type}`}
        size="middle"
        loading={loading}
        pagination={false}
        scroll={{ x: 'max-content' }}
        dataSource={data?.rows ?? []}
        locale={{ emptyText: data ? 'Nothing was sold on these days' : 'Pick the days' }}
        columns={[
          { title: 'Channel', render: (_, row) => channels[row.channel] },
          { title: 'Destination', render: (_, row) => row.destination ?? 'Not known' },
          { title: 'Type', render: (_, row) => (row.type ? types[row.type] : 'Not known') },
          { title: 'eSIMs sold', align: 'right', sorter: (a, b) => a.cards - b.cards, render: (_, row) => row.cards },
          { title: 'Refunded', align: 'right', sorter: (a, b) => a.refundedCards - b.refundedCards, render: (_, row) => row.refundedCards },
          {
            title: 'Refund rate',
            align: 'right',
            sorter: (a, b) => Number(a.refundRatePercent) - Number(b.refundRatePercent),
            render: (_, row) => `${row.refundRatePercent}%`,
          },
          { title: 'Profit', align: 'right', sorter: (a, b) => Number(a.profitMyr) - Number(b.profitMyr), render: (_, row) => <Profit amount={row.profitMyr} estimated={row.estimated} /> },
        ]}
        summary={() =>
          data &&
          data.rows.length > 0 && (
            <Table.Summary.Row>
              <Table.Summary.Cell index={0} colSpan={3}>
                <Typography.Text strong>Total</Typography.Text>
              </Table.Summary.Cell>
              <Table.Summary.Cell index={3} align="right">{data.total.cards}</Table.Summary.Cell>
              <Table.Summary.Cell index={4} align="right">{data.total.refundedCards}</Table.Summary.Cell>
              <Table.Summary.Cell index={5} align="right">{data.total.refundRatePercent}%</Table.Summary.Cell>
              <Table.Summary.Cell index={6} align="right">
                <Profit amount={data.total.profitMyr} estimated={data.total.estimated} />
              </Table.Summary.Cell>
            </Table.Summary.Row>
          )
        }
      />
    </Flex>
  );
}
