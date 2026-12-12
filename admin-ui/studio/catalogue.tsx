import { useState } from 'react';
import { ArrowRight, ChevronRight, Minus, Plus, ShoppingCart } from 'lucide-react';
import {
  useStudio,
  destinations,
  Flag,
  Country,
  Field,
  CopyText,
  Choice,
  Panel,
  Tag,
  variation,
  label,
  data,
  type Plan,
} from './common.js';

const bySize = (a: Plan, b: Plan) => (a.gb ?? Infinity) - (b.gb ?? Infinity) || a.days - b.days;
export function Shop() {
  const { plans, plan: p, choose, run } = useStudio();
  const [qty, set] = useState(3);
  const [request, rekey] = useState(() => crypto.randomUUID());
  const published = plans.filter((x) => variation(x)?.listed && variation(x)?.price);
  const similar = published.filter((x) => variation(x)?.listing === variation(p)?.listing).sort(bySize);
  function pick(country: string, daily: boolean, gb = p.gb, days = p.days) {
    const group = published.filter((x) => x.country === country && x.daily === daily).sort(bySize);
    const options = group.filter((x) => x.gb === gb);
    const target = options.find((x) => x.days === days) ?? options[0] ?? group[0];
    if (target) {
      choose(target);
      rekey(crypto.randomUUID());
    }
  }
  const v = variation(p)!;
  const change = (delta: number) => {
    set(qty + delta);
    rekey(crypto.randomUUID());
  };
  return (
    <>
      <div className="title">
        <h1>Choose your travel eSIM</h1>
      </div>
      <div className="cols">
        <section className="surface padded stack shop">
          <div className="spread wrap">
            <h2>Destination</h2>
            <Choice title="Destination" items={destinations} value={p.country} onPick={(k) => pick(k, p.daily)} />
          </div>
          <div className="row tabs">
            {[true, false].map((d) => (
              <button key={String(d)} className="btn option" aria-pressed={p.daily === d} onClick={() => pick(p.country, d)}>
                {d ? 'Day pass' : 'Data plan'}
              </button>
            ))}
          </div>
          <div>
            <h3>{p.daily ? 'Daily allowance' : 'Total data'}</h3>
            <div className="row wrap top">
              {[...new Map(similar.map((x) => [x.gb, x])).values()].map((x) => (
                <button key={data(x)} className="btn option" aria-pressed={x.gb === p.gb} onClick={() => pick(p.country, p.daily, x.gb)}>
                  {data(x)}
                </button>
              ))}
            </div>
          </div>
          <div>
            <h3>Duration in days</h3>
            <div className="row wrap top days">
              {similar
                .filter((x) => x.gb === p.gb)
                .map((x) => (
                  <button
                    key={x.days}
                    className="btn option"
                    aria-pressed={x.days === p.days}
                    onClick={() => pick(p.country, p.daily, p.gb, x.days)}
                  >
                    {x.days}
                  </button>
                ))}
            </div>
          </div>
          <div className="spread">
            <h3>Quantity</h3>
            <div className="row counter">
              <button className="icon" aria-label="Decrease" disabled={qty === 1} onClick={() => change(-1)}>
                <Minus size={16} />
              </button>
              <b>{qty}</b>
              <button className="icon" aria-label="Increase" disabled={qty === 10} onClick={() => change(1)}>
                <Plus size={16} />
              </button>
            </div>
          </div>
        </section>
        <aside className="surface padded stack">
          <h2>Order summary</h2>
          <Country p={p} />
          <p>
            {p.rule}. Activate within {p.validity} days of purchase.
          </p>
          <dl>
            <Field name="Unit price">RM {v.price}</Field>
            <Field name="Quantity">{qty}</Field>
          </dl>
          <div className="spread">
            <h3>Total</h3>
            <h2>RM {(Number(v.price) * qty).toFixed(2)}</h2>
          </div>
          <button
            className="btn primary widebtn"
            disabled={!v.listed || !v.price}
            onClick={() => void run({ type: 'pay', request, qty, sku: v.sku, price: v.price! })}
          >
            <ShoppingCart size={17} />
            {v.listed ? 'Simulate payment' : 'Unavailable'}
          </button>
          <small>Demo checkout. No payment will be taken.</small>
        </aside>
      </div>
    </>
  );
}

const shops: Record<string, string> = { SP1: 'Shopee MY', LZ1: 'Lazada MY', WEB: 'Website' };
export function Listings() {
  const { plans, state, choose, go } = useStudio();
  const [shop, select] = useState('SP1'),
    [place, filter] = useState('CN');
  const [group, open] = useState<string>(),
    [plan, show] = useState<Plan>();
  const groups = new Map<string, Plan[]>();
  for (const p of plans) {
    const v = variation(p, shop);
    if (!v?.price) continue;
    if (!groups.has(v.listing)) groups.set(v.listing, []);
    groups.get(v.listing)!.push(p);
  }
  const rows = [...groups.entries()]
    .filter(([, ps]) => !place || ps[0]!.country === place)
    .sort(
      ([a, pa], [b, pb]) =>
        pa[0]!.country.localeCompare(pb[0]!.country) ||
        Number(pb[0]!.daily) - Number(pa[0]!.daily) ||
        a.localeCompare(b, undefined, { numeric: true }),
    );
  const max = shop === 'SP1' ? 50 : shop === 'LZ1' ? 60 : Infinity;
  const variant = plan && variation(plan, shop);
  const close = () => {
    open(undefined);
    show(undefined);
  };
  return (
    <>
      <div className="spread title wrap">
        <h1>Channel listings</h1>
        <Choice title="Destination" items={{ '': 'All destinations', ...destinations }} value={place} onPick={filter} />
      </div>
      <div className="row wrap channels">
        {Object.entries(shops).map(([key, title]) => (
          <button key={key} className="btn option" aria-pressed={key === shop} onClick={() => select(key)}>
            {title}
          </button>
        ))}
      </div>
      <p className="top bottom">
        {groups.size} listings across all destinations · {[...groups.values()].flat().length} products mapped ·{' '}
        {isFinite(max) ? 'Up to ' + max + ' options per listing' : 'No variation limit'}
        {shop === 'SP1' ? ' · Price ratio up to 7×' : ''}
      </p>
      <div className="surface groups">
        {rows.map(([code, ps]) => {
          const p = ps[0]!,
            prices = ps.map((x) => Math.round(Number(variation(x, shop)!.price) * 100)),
            lo = Math.min(...prices),
            hi = Math.max(...prices);
          const days = Array.from(new Set(ps.map((x) => x.days))).sort((a, b) => a - b),
            sizes = Array.from(
              new Set(
                ps
                  .slice()
                  .sort(bySize)
                  .map((x) => (x.gb === null ? 'Unlimited' : x.gb + ' GB')),
              ),
            );
          const ok = ps.length <= max && (shop !== 'SP1' || hi <= lo * 7);
          return (
            <button key={code} className="group" onClick={() => open(code)}>
              <span className="country">
                <Flag place={p.country} />
                <span>
                  <b>
                    {destinations[p.country]} · {p.daily ? 'Day pass' : 'Data plan'}
                  </b>
                  <span className="sub">
                    {sizes.join(' / ')} · {days[0]}–{days.at(-1)} days
                  </span>
                </span>
              </span>
              <span>
                {ps.length} options
                <span className="sub">
                  {sizes.length} data × {days.length} days
                </span>
              </span>
              <span>
                RM {(lo / 100).toFixed(2)} – RM {(hi / 100).toFixed(2)}
                <span className="sub">{lo ? (hi / lo).toFixed(2) + '× price ratio' : 'Free option'}</span>
              </span>
              <Tag color={ok ? 'green' : 'bad'}>{ok ? 'Valid' : 'Check'}</Tag>
              <ChevronRight size={16} />
            </button>
          );
        })}
      </div>
      {group && (
        <Panel wide title="Listing variations" close={close}>
          <h3>{group}</h3>
          <div>
            {groups
              .get(group)
              ?.slice()
              .sort(bySize)
              .map((x) => {
                const v = variation(x, shop)!;
                return (
                  <button key={v.sku} className="row hist pick" onClick={() => show(x)}>
                    <span className="grow">
                      {label(x)}
                      <span className="sub id">{v.sku}</span>
                    </span>
                    RM {v.price}
                    <ChevronRight size={15} />
                  </button>
                );
              })}
          </div>
        </Panel>
      )}
      {plan && variant && (
        <Panel
          wide
          title="Variation mapping"
          close={() => show(undefined)}
          foot={
            <button
              className="btn primary"
              onClick={() => {
                choose(plan);
                go('shop');
              }}
            >
              View on website <ArrowRight size={15} />
            </button>
          }
        >
          <Country p={plan} />
          <dl>
            <Field name="Seller SKU">
              <CopyText text={variant.sku} />
            </Field>
            <Field name="Provider product">
              <CopyText text={plan.code} />
            </Field>
            <Field name="Provider cost">USD {plan.usd}</Field>
            <Field name="Exchange rate">{state.fx} MYR / USD</Field>
            <Field name="Default markup">{state.markup}×</Field>
            <Field name="Channel price">RM {variant.price}</Field>
          </dl>
          <h3>Channel mapping</h3>
          <dl>
            {Object.entries(shops).map(([key, t]) => (
              <Field key={key} name={t}>
                {variation(plan, key)?.listing}
              </Field>
            ))}
          </dl>
        </Panel>
      )}
    </>
  );
}
