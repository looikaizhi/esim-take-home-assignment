import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  CardSim,
  ChevronRight,
  CircleCheck,
  ClipboardList,
  Globe,
  LayoutDashboard,
  Radio,
  RefreshCw,
  Repeat2,
  Server,
  ShoppingBag,
  Wallet,
} from 'lucide-react';
import { Country, Field, Tag, destinations, short, useStudio } from './common.js';
import { shops, photo } from './store/model.js';
import chip from './chip.svg';
import { scenarios, type Scenario } from './walkthrough.js';

const views = [
  ['buyer', 'Storefront', 'Shop for plans and receive eSIMs.', 'shop'],
  ['admin', 'Admin', 'Manage orders, refunds and profit.', 'todo'],
  ['provider', 'Provider', 'Simulate issuance, webhooks and data usage.', 'sim'],
] as const;
const symbols = { purchase: ShoppingBag, duplicate: Repeat2, refund: CardSim, failure: RefreshCw, settlement: Wallet };
function Artwork({ role }: { role: (typeof views)[number][0] }) {
  if (role === 'provider')
    return (
      <div className="h-art" aria-hidden>
        <div className="mnet">
          <svg viewBox="0 0 290 145" fill="none">
            <path
              stroke="#9f8ad4"
              strokeWidth="1.5"
              strokeDasharray="4 3"
              d="M15 35H70Q83 35 83 48V63Q83 73 93 73H185Q205 73 205 53V43Q205 32 219 32H275M30 113H66Q83 113 83 96V83Q83 73 98 73H191Q205 73 205 89V101Q205 114 219 114H256"
            />
          </svg>
          <div className="mchip">
            <img src={chip} alt="" />
          </div>
          {[Server, Radio, Globe, CircleCheck].map((Icon, i) => (
            <span key={i} className={'net' + i}>
              <Icon size={20} />
            </span>
          ))}
        </div>
      </div>
    );
  const buyer = role === 'buyer';
  return (
    <div className="h-art" aria-hidden>
      <div className="mockwin">
        <div className="mbar">
          <i />
          <i />
          <i />
          <div />
        </div>
        {buyer ? (
          <>
            <div className="mtrip">
              <img src={photo('TH')} alt="" />
              <b>Explore Thailand</b>
              <small>Travel eSIM</small>
            </div>
            <div className="mplaces">
              {['CN', 'SG', 'VN'].map((c) => (
                <div key={c}>
                  <img src={photo(c)} alt="" />
                  {destinations[c]}
                </div>
              ))}
            </div>
          </>
        ) : (
          <div className="madmin">
            <div className="mside">
              {[LayoutDashboard, ShoppingBag, Repeat2, Activity].map((Icon, i) => (
                <Icon key={i} size={10} />
              ))}
            </div>
            <div className="mplot">
              Order activity
              <svg viewBox="0 0 160 50" fill="none">
                <defs>
                  <linearGradient id="fade" x2="0" y2="1">
                    <stop stopColor="#497fe9" stopOpacity=".3" />
                    <stop offset="1" stopColor="#497fe9" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <path stroke="#dfe8f8" strokeDasharray="3 2" d="M0 9H160M0 27H160M0 45H160" />
                <path fill="url(#fade)" d="M0 40 15 33 27 36 44 21 62 30 78 23 90 27 104 13 116 18 139 7 160 9V50H0Z" />
                <path stroke="#457ce2" strokeWidth="2.4" d="M0 40 15 33 27 36 44 21 62 30 78 23 90 27 104 13 116 18 139 7 160 9" />
              </svg>
              {[1, 2, 3].map((i) => (
                <div key={i}>
                  <i />
                  <i />
                  <i />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      <div className="mfloat">{buyer ? <ShoppingBag size={23} /> : <ClipboardList size={23} />}</div>
    </div>
  );
}
export function Hub({ start, resume, tour }: { start: (s: Scenario) => void; resume: () => void; tour?: Scenario }) {
  const { state, go, detail: o, inspect, plans } = useStudio();
  const p = plans.find((p) => p.variations.some((v) => v.sku === o?.items[0]?.sku));
  const delivered = o?.cards.filter((u) => u.delivery).length;
  const status = o?.cards.some((u) => u.refund?.status === 'REQUESTED')
    ? 'In review'
    : o?.cards.some((u) => u.refund?.status === 'APPROVED')
      ? 'Refund processed'
      : delivered === o?.cards.length
        ? 'Delivered'
        : 'Action needed';
  return (
    <main className="view-hub">
      <div className="spread wrap htitle">
        <div>
          <h1>Demo workspace</h1>
          <p>Follow an eSIM order from checkout to settlement.</p>
        </div>
        <div className="row hstatus">
          <i />
          Local simulation
        </div>
      </div>
      <div className="hcards">
        {views.map(([r, title, d, page]) => (
          <article key={r} className={'hcard surface ' + r}>
            <button className="hopen" onClick={() => go(page)}>
              <Artwork role={r} />
              <div className="hcontent">
                <h2>
                  {title}
                  <ArrowRight size={20} />
                </h2>
                <p>{d}</p>
              </div>
            </button>
            <a
              href={page === 'todo' ? '#/todo' : '#' + page}
              target="_blank"
              rel="noopener"
              className="htab"
              aria-label={'Open ' + title + ' in a new tab'}
              title={'Open ' + title + ' in a new tab'}
            >
              <ArrowUpRight size={17} />
            </a>
          </article>
        ))}
      </div>
      <div className="hlower">
        <section className="surface">
          <div className="spread">
            <h2>Guided scenarios</h2>
            <span className="muted">5 walkthroughs</span>
          </div>
          {(Object.keys(symbols) as (keyof typeof symbols)[]).map((id, i) => {
            const Icon = symbols[id];
            const [title, description] = scenarios[id];
            return (
              <button className="row hrule" key={id} onClick={() => start(id)}>
                <span className={'hi i' + i}>
                  <Icon size={19} />
                </span>
                <span className="grow">
                  <b>{title}</b>
                  <span className="sub">{description}</span>
                </span>
                <span className="hch">{id === 'settlement' ? 'Shopee MY' : 'Website'}</span>
                <ChevronRight size={17} />
              </button>
            );
          })}
        </section>
        <section className="surface track">
          <div className="spread">
            <h2>Current session</h2>
            <button className="link" onClick={() => go('orders')}>
              Orders <ArrowRight size={14} />
            </button>
          </div>
          {o ? (
            <div className="horder">
              <div className="spread">
                <b>
                  {short(o.id)} · {shops[o.shop].brand}
                </b>
                <Tag color={status === 'Action needed' ? 'warn' : 'green'}>{status}</Tag>
              </div>
              {p && <Country p={p} />}
              <dl>
                <Field name="eSIMs delivered">
                  {delivered} / {o.cards.length}
                </Field>
                <Field name="Issuance callbacks">{o.receipts.filter((r) => r.eventType === 1).length}</Field>
                {o.profit && <Field name={o.profit.estimated ? 'Estimated profit' : 'Order profit'}>RM {o.profit.profitMyr}</Field>}
              </dl>
            </div>
          ) : (
            <div className="hblank">
              <div>
                <ClipboardList size={34} />
                <i>
                  <Activity size={17} />
                </i>
              </div>
              <h3>{tour ? 'Ready for checkout' : 'No new orders yet'}</h3>
              <p>{tour ? scenarios[tour][0] : 'Try a purchase, duplicate callbacks and a partial refund on one order.'}</p>
            </div>
          )}
          {tour ? (
            <button className="btn primary" onClick={resume}>
              Resume walkthrough <ArrowRight size={16} />
            </button>
          ) : (
            <>
              {o && (
                <button className="btn" onClick={() => inspect(o.id)}>
                  View order
                </button>
              )}
              <button className="btn primary" onClick={() => start('full')}>
                Start full demo <ArrowRight size={16} />
              </button>
            </>
          )}
          <div className="hfoot">
            {state.orders.length} order{state.orders.length === 1 ? '' : 's'} this run · {state.queue.length} queued rules
          </div>
        </section>
      </div>
    </main>
  );
}
