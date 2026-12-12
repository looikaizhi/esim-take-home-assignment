import { Alert, Input, Segmented } from 'antd';
import { useState } from 'react';
import type { ReportPage as Report, ReportRow } from '../../src/admin/api.js';
import { useLoad } from './client.js';
import { DataTable } from './data-table.js';
import { Heading } from './ui.js';
import { ChannelLabel, Profit, ringgit } from './format.js';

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
  const invalid = !!days.from && !!days.to && days.from > days.to;
  const whole = !!days.from && !!days.to && !invalid;
  const { data, error, loading } = useLoad<Report>(whole ? `report?from=${days.from}&to=${days.to}` : null);

  const selected = presets.find((p) => p.days().from === days.from && p.days().to === days.to)?.label;
  const high = Math.max(1, ...(data?.rows.map((row) => row.cards) ?? []));
  return (
    <>
      <Heading title="Report">
        <Segmented
          value={selected ?? ''}
          options={presets.map((p) => p.label)}
          onChange={(key) => setDays(presets.find((p) => p.label === key)!.days())}
        />
        <Input type="date" aria-label="From" value={days.from} onChange={(e) => setDays({ ...days, from: e.target.value })} />
        <span className="muted">to</span>
        <Input type="date" aria-label="To" value={days.to} onChange={(e) => setDays({ ...days, to: e.target.value })} />
      </Heading>
      <div className="stack">
        {invalid && <Alert type="warning" title="Select a start date on or before the end date." showIcon />}
        {error && <Alert type="error" title={error} showIcon />}
        {data && data.rows.length > 0 && (
          <dl className="panel report-summary">
            <div>
              <dt>eSIMs sold</dt>
              <dd>{data.total.cards.toLocaleString('en-GB')}</dd>
            </div>
            <div>
              <dt>Refunded</dt>
              <dd>{data.total.refundedCards}</dd>
            </div>
            <div>
              <dt>Refund rate</dt>
              <dd>{data.total.refundRatePercent}%</dd>
            </div>
            <div>
              <dt>Profit {data.total.estimated && '· Estimated'}</dt>
              <dd className={data.total.profitMyr.startsWith('-') ? 'negative' : ''}>{ringgit(data.total.profitMyr)}</dd>
            </div>
          </dl>
        )}
        <DataTable<ReportRow>
          rowKey={({ channel, destination, type }) => `${channel} ${destination} ${type}`}
          size="middle"
          loading={loading}
          pagination={false}

          dataSource={data?.rows ?? []}
          locale={{ emptyText: data ? 'Nothing was sold on these days' : 'Pick the days' }}
          columns={[
            { title: 'Channel', render: (_, row) => <ChannelLabel channel={row.channel} /> },
            { title: 'Destination', render: (_, row) => row.destination ?? 'Not known' },
            { title: 'Plan type', render: (_, row) => (row.type ? types[row.type] : 'Not known') },
            {
              title: 'eSIMs sold',
              align: 'right',
              defaultSortOrder: 'descend',
              sorter: (a, b) => a.cards - b.cards,
              render: (_, row) => (
                <>
                  <span className="sales-meter" aria-hidden>
                    <i style={{ width: `${(100 * row.cards) / high}%` }} />
                  </span>
                  {row.cards}
                </>
              ),
            },
            {
              title: 'Refunded',
              align: 'right',
              sorter: (a, b) => a.refundedCards - b.refundedCards,
              render: (_, row) => row.refundedCards,
            },
            {
              title: 'Refund rate',
              align: 'right',
              sorter: (a, b) => Number(a.refundRatePercent) - Number(b.refundRatePercent),
              render: (_, row) => `${row.refundRatePercent}%`,
            },
            {
              title: 'Profit',
              align: 'right',
              sorter: (a, b) => Number(a.profitMyr) - Number(b.profitMyr),
              render: (_, row) => <Profit amount={row.profitMyr} estimated={row.estimated} />,
            },
          ]}
        />
        <Alert
          type="info"
          showIcon
          title="Orders and refunds count toward the original order date in Malaysia. Past figures can change. Estimated profit includes payments awaiting settlement."
        />
      </div>
    </>
  );
}
