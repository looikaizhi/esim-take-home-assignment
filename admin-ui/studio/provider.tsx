import { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleDashed,
  Clock3,
  Ellipsis,
  History,
  ListOrdered,
  Plus,
  Radio,
  Repeat2,
  Search,
  ShoppingBag,
  Webhook,
  X,
} from 'lucide-react';
import type { Rule, Trace } from '../../demo/studio/provider.js';
import {
  useStudio,
  Panel,
  Tag,
  Choice,
  Country,
  CopyText,
  Field,
  MoneyInput,
  label,
  destinations,
  time,
  type Card,
  type Plan,
  type Action,
} from './common.js';

const modes = {
  normal: ['Successful purchase', 1, 'Issue one eSIM and send a webhook after accepting the purchase.'],
  'notify-three-times': ['Duplicate webhooks', 3, 'Send three issuance webhooks with the same idempotency key. Only one eSIM is issued.'],
  'notify-first': ['Webhook first', 1, 'Send the issuance webhook before returning the purchase response.'],
  'accept-then-time-out': ['Delayed response', 1, 'Issue the eSIM and notify the shop. Delay the response beyond the client timeout.'],
  'time-out-then-4010': [
    'Timeout, then 4010',
    0,
    'Issue silently. The initial request times out and the next attempt with the same key returns 4010.',
  ],
  'fail-then-succeed': ['Failure, then success', 2, 'Send a failure event followed by success for the same purchase key.'],
  'never-notify': ['Missing webhook', 0, 'Issue silently. Run the scheduled lookup in Admin to retrieve this card.'],
  'low-balance': ['Insufficient balance', 0, 'Decline the purchase with 4010. No eSIM is issued.'],
  'no-card': ['No cards available', 0, 'Decline the purchase with 5044. No eSIM is issued.'],
  'not-on-sale': ['Product off sale', 0, 'Decline the purchase with 4013. No eSIM is issued.'],
  http: ['HTTP error', 0, 'Return an HTTP error without issuing a card or sending a webhook.'],
} as const;
type Mode = keyof typeof modes;
const modeNames = Object.fromEntries(Object.entries(modes).map(([k, v]) => [k, v[0]]));
const name = (r: Rule) => (typeof r === 'number' ? 'HTTP ' + r : modes[r][0]);
const tags: Record<string, [string, string]> = {
  NOTACTIVE: ['Issued', 'blue'],
  installed: ['Installed', 'violet'],
  INUSE: ['In use', 'green'],
  USED: ['Used', ''],
  TERMINATION: ['Terminated', 'bad'],
};
const status = (c: Card) => (c.installed && c.status === 'NOTACTIVE' ? 'installed' : c.status);
const tag = (c: Card) => <Tag color={tags[status(c)]?.[1]}>{tags[status(c)]?.[0] ?? c.status}</Tag>;
function Wire({ n }: { n: number }) {
  const levels = n === 3 ? [10, 56, 33] : n === 2 ? [10, 56] : [33];
  return (
    <svg className={'wire ' + (!n ? 'off' : '')} viewBox="0 0 200 66" preserveAspectRatio="none" aria-hidden>
      {levels.map((y, i) => (
        <g key={y}>
          <path d={`M0 33H40 C65 33 60 ${y} 83 ${y}H117 C140 ${y} 135 33 160 33H200`} />
          {n > 0 && <circle className="dot" cx={94 + 13 * i} cy={y} r="3.6" />}
        </g>
      ))}
    </svg>
  );
}
function Diagram({ mode }: { mode: Mode }) {
  const n = modes[mode][1],
    fail = !n && !['time-out-then-4010', 'never-notify'].includes(mode);
  return (
    <figure className="flow" aria-label="Scenario preview">
      <div className="pipeline">
        <Wire n={1} />
        <Wire n={n} />
        <div className="stage s1">
          <div className="node">
            <ShoppingBag size={30} />
          </div>
          <strong>1 request</strong>
        </div>
        <div className="stage s2">
          <div className={'node ' + (fail ? 'bad' : 'sim')}>
            {fail ? <X size={30} /> : <img src={new URL('./chip.svg', import.meta.url).href} alt="" />}
          </div>
          <strong>{fail ? 'No eSIM' : '1 eSIM issued'}</strong>
        </div>
        <div className="stage s3">
          <div className={'node ' + (!n ? 'dim' : '')}>
            <Webhook size={34} />
          </div>
          {n > 1 && <span className="bubble">×{n}</span>}
          <strong>
            {n || 'No'} webhook{n === 1 ? '' : 's'}
          </strong>
        </div>
      </div>
    </figure>
  );
}
function Rules() {
  const {
    state: { queue },
    run,
  } = useStudio();
  const [mode, set] = useState<Mode>('notify-three-times'),
    [code, change] = useState('500'),
    [open, toggle] = useState(false);
  const update = (rules: Rule[]) => run({ type: 'queue', rules });
  const move = (i: number, d: number) => {
    const next = queue.slice();
    next.splice(i + d, 0, next.splice(i, 1)[0]!);
    void update(next);
  };
  return (
    <section className="surface studio">
      <div className="setup">
        <div className="spread">
          <h2>{queue.length ? 'Add a rule' : 'Next purchase'}</h2>
          <button className="link queue-link" onClick={() => toggle(true)}>
            <ListOrdered size={16} />
            Queue <span className="count">{queue.length}</span>
          </button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void update([...queue, mode === 'http' ? Number(code) : mode]);
          }}
        >
          <div className="scenario-line">
            <label className="select scenario">
              <Repeat2 size={17} />
              <select aria-label="Purchase scenario" value={mode} onChange={(e) => set(e.target.value as Mode)}>
                {Object.entries(modeNames).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
              <ChevronDown size={16} />
            </label>
            <button className="btn primary run" disabled={queue.length >= 50}>
              {queue.length ? <Plus size={16} /> : <Check size={16} />}
              {queue.length ? 'Add to queue' : 'Apply to next purchase'}
            </button>
          </div>
          {mode === 'http' && (
            <label className="row bottom">
              HTTP status
              <input required type="number" min="400" max="599" value={code} onChange={(e) => change(e.target.value)} />
            </label>
          )}
        </form>
        <p className="explain">{modes[mode][2]}</p>
        <div className={'row plan-change ' + (queue.length ? 'armed' : '')} role="status">
          {queue[0] ? (
            <>
              <Radio size={17} />
              <span className="grow">Waiting for purchase · {name(queue[0])}</span>
              <button className="link" onClick={() => toggle(true)}>
                Manage
              </button>
            </>
          ) : (
            <>
              <CircleDashed size={17} />
              Normal response until a rule is applied
            </>
          )}
        </div>
      </div>
      <Diagram mode={mode} />
      {open && (
        <Panel
          wide
          title="Purchase queue"
          close={() => toggle(false)}
          foot={
            <>
              <button className="btn" onClick={() => void update([])}>
                Clear queue
              </button>
              <button className="btn primary" onClick={() => toggle(false)}>
                Done
              </button>
            </>
          }
        >
          <p>Each incoming purchase consumes one rule. Add rules from the simulator, then place an order in Storefront.</p>
          {!queue.length && <h3>No rules queued</h3>}
          <div>
            {queue.map((r, i) => (
              <div className="row pick" key={i}>
                <span className="count">{i + 1}</span>
                <b className="grow">{name(r)}</b>
                <button className="icon" aria-label="Move up" disabled={!i} onClick={() => move(i, -1)}>
                  <ArrowUp size={16} />
                </button>
                <button className="icon" aria-label="Move down" disabled={i === queue.length - 1} onClick={() => move(i, 1)}>
                  <ArrowDown size={16} />
                </button>
                <button className="icon" aria-label="Remove" onClick={() => void update(queue.filter((_, j) => j !== i))}>
                  <X size={16} />
                </button>
              </div>
            ))}
          </div>
        </Panel>
      )}
    </section>
  );
}
const num = (n: number) => Number(n.toFixed(2));
function Usage({ c, p }: { c: Card; p: Plan }) {
  if (c.status === 'NOTACTIVE') return <span className="muted">—</span>;
  return (
    <div className="usage">
      {num(c.used)}
      {p.gb ? ' / ' + p.gb : ''} GB{p.daily && <small> today</small>}
      {p.gb && (
        <div className={'meter ' + (c.used >= p.gb ? 'full' : '')}>
          <i style={{ width: (100 * c.used) / p.gb + '%' }} />
        </div>
      )}
    </div>
  );
}
const replays = {
  success: 'Resend issuance',
  exact: 'Repeat exact payload',
  stale: 'Send stale status',
  failure: 'Send late failure',
} as const;
type Phone = Extract<Action, { type: 'phone' }>;
export function Traces({ events }: { events: (Trace & { status?: string })[] }) {
  return (
    <div className="timeline">
      {events.map((e, i) => (
        <details key={i + e.at}>
          <summary>
            <span className="grow">
              {e.rule ? name(e.rule) : e.name}
              <span className="sub">
                {time(e.at)} · {e.eventType ? 'eventType ' + e.eventType : e.name} · {e.result}
              </span>
            </span>
            {e.status && <small>{e.status}</small>}
            <ChevronDown size={15} />
          </summary>
          <pre>{JSON.stringify(e.fields, null, 2)}</pre>
        </details>
      ))}
    </div>
  );
}
function Edit({ c, p, close, mode }: { c: Card; p: Plan; close: () => void; mode: 'usage' | 'send' }) {
  const { run } = useStudio(),
    [gb, set] = useState(String(c.used)),
    [kind, pick] = useState<keyof typeof replays>('success');
  const usage = mode === 'usage',
    limit = p.gb ?? 10000;
  return (
    <Panel title={usage ? 'Edit usage' : 'Send webhook'} close={close}>
      <Country p={p} />
      <CopyText text={c.iccid} />
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await run({ type: 'phone', iccid: c.iccid, action: usage ? 'usage' : kind, gb: usage ? Number(gb) : undefined })) close();
        }}
      >
        {usage ? (
          <>
            <MoneyInput title={p.daily ? 'Data used today (GB)' : 'Total data used (GB)'} value={gb} max={limit} change={set} />
            {p.gb && (
              <input type="range" aria-label="Usage" min="0" max={limit} step=".01" value={gb} onChange={(e) => set(e.target.value)} />
            )}
            <p>
              {p.rule}. {!p.daily && 'Using the entire pack marks it used.'}
            </p>
            <p className="note">Data usage is simulated. Only service status changes trigger a signed webhook.</p>
          </>
        ) : (
          <>
            <Choice title="Replay type" items={replays} value={kind} onPick={(v) => pick(v as keyof typeof replays)} />
            <p>Send a signed webhook to the local receiver. Check the receipt and costs in Admin.</p>
          </>
        )}
        <button className="btn primary">{usage ? 'Save usage' : 'Send webhook'}</button>
      </form>
    </Panel>
  );
}
function CardAction({ c, edit, details }: { c: Card; edit: () => void; details?: () => void }) {
  const { run } = useStudio();
  const submit = (action: Phone['action']) => void run({ type: 'phone', action, iccid: c.iccid });
  if (c.status === 'NOTACTIVE')
    return (
      <button className="btn green sm" onClick={() => submit(c.installed ? 'connect' : 'install')}>
        {c.installed ? 'Start use' : 'Install'}
      </button>
    );
  if (c.status === 'INUSE')
    return (
      <button className="btn sm" onClick={edit}>
        Edit usage
      </button>
    );
  return details ? (
    <button className="btn sm" onClick={details}>
      Details
    </button>
  ) : null;
}
function Details({ c, p, close, edit }: { c: Card; p: Plan; close: () => void; edit: (mode: 'send' | 'usage') => void }) {
  const { run, state } = useStudio();
  return (
    <Panel
      wide
      title="eSIM details"
      close={close}
      foot={
        <>
          <button className="btn" onClick={() => edit('send')}>
            <Repeat2 size={16} />
            Send webhook
          </button>
          <CardAction c={c} edit={() => edit('usage')} />
        </>
      }
    >
      <div className="spread">
        <Country p={p} />
        {tag(c)}
      </div>
      <dl>
        {Object.entries({
          ICCID: c.iccid,
          'Provider order': c.orderNo,
          'Channel order': c.channelOrderNo,
          'Idempotency key': c.idempotencyKey,
          'Product code': p.code,
        }).map(([key, v]) => (
          <Field name={key} key={key}>
            <CopyText text={v} />
          </Field>
        ))}
        <Field name="Card type">{p.code.includes('-K7-') ? 'K7' : 'AB2'}</Field>
        <Field name="Profile">{c.installed ? 'Installed' : 'Not installed'}</Field>
        <Field name="Data used">
          <Usage c={c} p={p} />
        </Field>
      </dl>
      {c.status === 'INUSE' && (
        <button className="link" onClick={() => void run({ type: 'phone', iccid: c.iccid, action: 'used' })}>
          Mark as used
        </button>
      )}
      <h3>Event history</h3>
      <Traces events={state.events.filter((e) => e.key === c.idempotencyKey)} />
    </Panel>
  );
}
export function Provider() {
  const { state, plans, page, search, filter, go } = useStudio(),
    sim = page === 'sim';
  const [local, type] = useState(''),
    [statusFilter, set] = useState(''),
    [index, change] = useState(0);
  const [opened, open] = useState(''),
    [editing, edit] = useState<{ mode: 'usage' | 'send'; id: string }>(),
    [event, view] = useState<Trace>();
  const q = sim ? filter : local;
  const product = (c: Card) => plans.find((p) => p.code === c.productCode)!;
  const match = (s: string) => s.toLowerCase().replaceAll(' ', '').includes(q.toLowerCase().replaceAll(' ', ''));
  const cards = state.cards.filter((c) => {
    const p = product(c);
    return (
      (!statusFilter || status(c) === statusFilter) &&
      match([c.iccid, c.orderNo, c.channelOrderNo, c.idempotencyKey, c.productCode, destinations[p.country], label(p)].join(' '))
    );
  });
  const events = state.events.filter(
    (e) =>
      (!statusFilter || e.kind === statusFilter) &&
      match(e.key + e.name + e.result + JSON.stringify(e.fields) + (e.rule ? name(e.rule) : '')),
  );
  const per = sim ? 6 : 10,
    total = sim ? cards.length : events.length,
    max = Math.max(0, Math.ceil(total / per) - 1),
    current = Math.min(index, max),
    start = current * per;
  const selected = state.cards.find((c) => c.iccid === opened),
    target = state.cards.find((c) => c.iccid === editing?.id);
  const query = (v: string) => {
    change(0);
    (sim ? search : type)(v);
  };
  const latest = state.events[0];
  return (
    <>
      <div className="title spread">
        <h1>{sim ? 'Provider simulator' : 'Event log'}</h1>
        {sim && (
          <button className="minor" onClick={() => go('events')}>
            <History size={16} />
            View events
          </button>
        )}
      </div>
      {sim && <Rules />}
      {sim && latest && (
        <div className="result row">
          <Radio size={17} />
          <div className="grow">
            <b>{latest.rule ? name(latest.rule) : latest.name}</b>
            <span>
              {time(latest.at)} · {latest.result}
            </span>
          </div>
          <button className="link" onClick={() => view(latest)}>
            View trace
          </button>
        </div>
      )}
      <div className="list-head spread wrap">
        <h2 className="row">
          {sim ? 'Issued eSIMs' : 'Provider events'} <span className="count">{total}</span>
        </h2>
        <div className="tools">
          <label className="search">
            <Search size={16} />
            <input
              type="search"
              aria-label="Search"
              placeholder={sim ? 'Search ICCID, order or plan' : 'Search events or orders'}
              value={q}
              onChange={(e) => query(e.target.value)}
            />
          </label>
          <Choice
            title="Filter"
            items={
              sim
                ? { '': 'All statuses', ...Object.fromEntries(Object.entries(tags).map(([k, [v]]) => [k, v])) }
                : { '': 'All events', Purchase: 'Purchase', Lookup: 'Lookup', Webhook: 'Webhook', Usage: 'Usage' }
            }
            value={statusFilter}
            onPick={(v) => {
              set(v);
              change(0);
            }}
          />
        </div>
      </div>
      {(q || statusFilter) && (
        <button
          className="link bottom"
          onClick={() => {
            query('');
            set('');
          }}
        >
          Clear filters
        </button>
      )}
      {!total ? (
        <div className="surface empty">
          <ShoppingBag size={26} />
          <h3>{q || statusFilter ? 'No matches' : sim ? 'Waiting for the first purchase' : 'No provider events yet'}</h3>
          {!q && !statusFilter && (
            <>
              <p>Place an order in Storefront to see the provider activity here.</p>
              <button className="btn green" onClick={() => go('shop')}>
                Open Storefront
              </button>
            </>
          )}
        </div>
      ) : (
        <>
          <div className="surface">
            {sim ? (
              <table className="issued">
                <thead>
                  <tr>
                    {['Plan', 'ICCID', 'Provider order', 'Status', 'Data used', 'Actions'].map((k) => (
                      <th key={k}>{k}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {cards.slice(start, start + per).map((c) => {
                    const p = product(c),
                      details = () => open(c.iccid);
                    return (
                      <tr
                        key={c.iccid}
                        data-open
                        onClick={(e) => {
                          if (!(e.target as HTMLElement).closest('button')) details();
                        }}
                      >
                        <td className="plan">
                          <Country p={p} />
                        </td>
                        <td className="cid" data-label="ICCID">
                          <CopyText text={c.iccid} />
                        </td>
                        <td className="ord">
                          <button className="order-id" onClick={details}>
                            {c.orderNo}
                          </button>
                        </td>
                        <td className="status">{tag(c)}</td>
                        <td className="data" data-label="Data used">
                          <Usage c={c} p={p} />
                        </td>
                        <td className="actions">
                          <div className="row">
                            <CardAction c={c} edit={() => edit({ mode: 'usage', id: c.iccid })} details={details} />
                            <button className="icon" aria-label={'More actions for ' + c.iccid} onClick={details}>
                              <Ellipsis size={18} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <div className="padded">
                <Traces events={events.slice(start, start + per)} />
              </div>
            )}
          </div>
          <div className="pages spread">
            <span>
              {start + 1}–{Math.min(total, start + per)} of {total}
            </span>
            <div className="row">
              <button className="icon" disabled={!current} aria-label="Previous" onClick={() => change(current - 1)}>
                <ChevronLeft size={16} />
              </button>
              {current + 1} / {max + 1}
              <button className="icon" disabled={current === max} aria-label="Next" onClick={() => change(current + 1)}>
                <ChevronRight size={16} />
              </button>
            </div>
          </div>
        </>
      )}
      {selected && (
        <Details c={selected} p={product(selected)} close={() => open('')} edit={(mode) => edit({ mode, id: selected.iccid })} />
      )}
      {target && editing && <Edit c={target} p={product(target)} mode={editing.mode} close={() => edit(undefined)} />}
      {event && (
        <Panel wide title="Event trace" close={() => view(undefined)}>
          <CopyText text={event.key} />
          <Traces events={state.events.filter((e) => e.key === event.key)} />
        </Panel>
      )}
    </>
  );
}
