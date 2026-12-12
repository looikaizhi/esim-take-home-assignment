import { useState } from 'react';
import { ArrowRight, ChevronRight } from 'lucide-react';
import { useStudio, destinations, Flag, Country, Field, CopyText, Choice, Panel, Tag, variation, label, type Plan } from './common.js';

import { bySize, shops, shopCodes, type Shop } from './store/model.js';
export function Listings() {
  const { plans, state, choose, go, shopping } = useStudio();
  const [shop, select] = useState<Shop>('SP1'),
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
  const max = shop.startsWith('SP') ? 50 : shop === 'LZ1' ? 60 : Infinity;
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
        {shopCodes.map((key) => (
          <button key={key} className="btn option" aria-pressed={key === shop} onClick={() => select(key)}>
            {shops[key].title}
          </button>
        ))}
      </div>
      <p className="top bottom">
        {groups.size} listings across all destinations · {[...groups.values()].flat().length} products mapped ·{' '}
        {isFinite(max) ? 'Up to ' + max + ' options per listing' : 'No variation limit'}
        {shop.startsWith('SP') ? ' · Price ratio up to 7×' : ''}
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
          const ok = ps.length <= max && (!shop.startsWith('SP') || hi <= lo * 7);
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
                shopping.switchShop(shop);
                shopping.quantity(1);
                choose(plan);
                go('product');
              }}
            >
              View in store <ArrowRight size={15} />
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
            {shopCodes.map((key) => (
              <Field key={key} name={shops[key].title}>
                {variation(plan, key)?.listing}
              </Field>
            ))}
          </dl>
        </Panel>
      )}
    </>
  );
}
