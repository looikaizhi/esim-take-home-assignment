import { useState } from 'react';
import { ChevronRight, Clock3, FileText, Minus, Plus, Send, ShoppingCart, Smartphone } from 'lucide-react';
import { CopyText, Country, Field, Flag, Panel, data, destinations, label, useStudio, variation, type Plan } from '../common.js';
import { Avatar } from './header.js';
import { Grid, Like, Poster } from './browse.js';
import { cents, count, photo, productName, rm, type Listing } from './model.js';

export function Counter({ n, change }: { n: number; change: (n: number) => void }) {
  return (
    <div className="amount">
      <button aria-label="Decrease quantity" disabled={n <= 1} onClick={() => change(n - 1)}>
        <Minus size={15} />
      </button>
      <span aria-live="polite">{n}</span>
      <button aria-label="Increase quantity" disabled={n >= 10} onClick={() => change(n + 1)}>
        <Plus size={15} />
      </button>
    </div>
  );
}
function Benefits() {
  const {
    plan,
    shopping: { web, store },
  } = useStudio();
  return (
    <div className="d-benefits">
      <div>
        <Send size={19} />
        <div>
          <b>Digital delivery</b>
          <p>{web ? 'Your QR code appears in My eSIMs.' : 'Get your code via ' + store.brand + ' chat.'}</p>
        </div>
      </div>
      <div>
        <Clock3 size={19} />
        <div>
          <b>Activation window</b>
          <p>{plan.validity} days from purchase. Your plan starts when you first connect.</p>
        </div>
      </div>
      <div>
        <Smartphone size={19} />
        <div>
          <b>Device compatibility</b>
          <p>Use an unlocked phone with eSIM support.</p>
        </div>
      </div>
    </div>
  );
}
function Gallery({ l }: { l: Listing }) {
  const { plan: p } = useStudio();
  const [slide, set] = useState(0);
  return (
    <div className="gallery">
      {slide === 0 ? (
        <Poster l={l} />
      ) : slide === 1 ? (
        <div className="info-slide">
          <h2>How to get connected</h2>
          <Benefits />
        </div>
      ) : (
        <div className="info-slide">
          <h2>Plan details</h2>
          <dl>
            <Field name="Destination">{destinations[p.country]}</Field>
            <Field name="Allowance">{data(p)}</Field>
            <Field name="Duration">{p.days} days</Field>
            <Field name="Delivery">Digital QR code</Field>
          </dl>
          <p>{p.rule}.</p>
        </div>
      )}
      <div className="thumbnails">
        {['Product photo', 'How to install', 'Plan details'].map((title, i) => (
          <button key={title} className={slide === i ? 'selected' : ''} aria-label={title} onClick={() => set(i)}>
            {i === 0 ? <img src={photo(p.country)} alt="" /> : i === 1 ? <Smartphone size={22} /> : <FileText size={22} />}
          </button>
        ))}
      </div>
    </div>
  );
}
function Specs({ l }: { l: Listing }) {
  const {
    plan: p,
    choose,
    shopping: { shop, web, qty, quantity, listings },
  } = useStudio();
  function opt(text: string, selected: boolean, plan?: Plan) {
    return (
      <button
        key={text}
        className={'sku-pick ' + (selected ? 'picked' : '')}
        disabled={!plan}
        aria-pressed={selected}
        onClick={() => plan && choose(plan)}
      >
        {text}
      </button>
    );
  }
  function best(options: Plan[]) {
    return options.find((x) => x.days === p.days && x.gb === p.gb) ?? options.find((x) => x.days === p.days) ?? options[0];
  }
  return (
    <>
      {web && (
        <div className="spec">
          <b>Plan type</b>
          <div>
            {[true, false].map((d) =>
              opt(
                d ? 'Day pass' : 'Data plan',
                d === p.daily,
                best(listings.find((x) => x.p.country === p.country && x.p.daily === d)?.ps ?? []),
              ),
            )}
          </div>
        </div>
      )}
      <div className="spec">
        <b>{p.daily ? 'Daily data' : 'Total data'}</b>
        <div>
          {[...new Set(l.ps.map((x) => x.gb))].map((g) => {
            const target = best(l.ps.filter((x) => x.gb === g))!;
            return opt(data(target), g === p.gb, target);
          })}
        </div>
      </div>
      <div className="spec">
        <b>{web ? 'Days' : 'Duration'}</b>
        <div>
          {l.ps
            .filter((x) => x.gb === p.gb)
            .map((x) => opt(String(x.days) + (web ? '' : x.days === 1 ? ' day' : ' days'), x.days === p.days, x))}
        </div>
      </div>
      <div className="spec quantity">
        <b>Quantity</b>
        <Counter n={qty} change={quantity} />
      </div>
      <div className="checkout-total spread">
        <span>
          {qty} × {label(p)}
        </span>
        <b>{rm(qty * cents(variation(p, shop)!.price!))}</b>
      </div>
    </>
  );
}
export function Product({ listing: l }: { listing: Listing }) {
  const {
    plan: p,
    go,
    shopping: { shop, store, web, lz, qty, listings, st, update, review },
  } = useStudio();
  const [modal, open] = useState<'buy' | 'add' | 'added' | 'limit'>();
  const v = variation(p, shop)!;
  const related = listings.filter((x) => x.key !== l.key && x.p.country === p.country).slice(0, 4);
  const back = () => go('shop');
  function complete(direct: boolean) {
    const line = { sku: v.sku, qty, selected: true };
    if (direct) {
      review({ request: crypto.randomUUID(), shop, fromCart: false, lines: [{ ...line, price: v.price! }] });
      go('checkout');
      return;
    }
    const prev = st.cart.find((x) => x.sku === v.sku);
    if ((prev?.qty ?? 0) + qty > 10) {
      open('limit');
      return;
    }
    update({ cart: prev ? st.cart.map((x) => (x === prev ? { ...line, qty: x.qty + qty } : x)) : [...st.cart, line] });
    open('added');
  }
  function start(direct: boolean) {
    if (!web && matchMedia('(max-width:765px)').matches) open(direct ? 'buy' : 'add');
    else complete(direct);
  }
  const info = (
    <div className="m-seller">
      <Avatar code={shop} />
      <div className="grow">
        <b>{store.name}</b>
        <span className="sub">{listings.length} products</span>
      </div>
      <button className="visit" onClick={back}>
        Visit store
      </button>
    </div>
  );
  return (
    <>
      <div className="crumbs">
        <button className="link" onClick={back}>
          {web ? 'Destinations' : store.brand + ' MY'}
        </button>
        <ChevronRight size={14} />
        {!web && (
          <>
            <button className="link" onClick={back}>
              {store.name}
            </button>
            <ChevronRight size={14} />
          </>
        )}
        <span>{productName(p)}</span>
      </div>
      <section className="purchase-layout">
        <div className="product-visual">
          {web ? (
            <>
              <div className="web-cover">
                <img src={photo(p.country)} alt={destinations[p.country]} />
                <Flag place={p.country} />
              </div>
              <Benefits />
            </>
          ) : (
            <Gallery l={l} />
          )}
        </div>
        <div className="product-main">
          <div className="p-heading">
            <h1>{web ? destinations[p.country] + ' eSIM' : productName(p) + ' · ' + l.duration}</h1>
            {!web && <Like l={l} />}
          </div>
          <p className="p-sub">{p.rule}.</p>
          <div className="p-price">
            <strong>RM {v.price}</strong>
            <span>per eSIM</span>
          </div>
          <Specs l={l} />
          <form
            id="buy-plan"
            className="buybar"
            onSubmit={(e) => {
              e.preventDefault();
              start(true);
            }}
          >
            <button type="button" className="buy-add" onClick={() => start(false)}>
              <ShoppingCart size={18} />
              Add to Cart
            </button>
            <button className="buy-direct" type="submit">
              {web ? 'Continue to checkout' : 'Buy Now'}
            </button>
          </form>
          <div className="detail-meta">
            <span>SKU</span>
            <CopyText text={v.sku} />
          </div>
        </div>
        {lz && (
          <aside className="service">
            <h3>Delivery &amp; service</h3>
            <Benefits />
            {info}
          </aside>
        )}
      </section>
      {!web && !lz && (
        <section className="sp-info">
          {info}
          <Benefits />
        </section>
      )}
      {!web && related.length > 0 && (
        <section className="related">
          <h2>More plans for {destinations[p.country]}</h2>
          <Grid list={related} />
        </section>
      )}
      {(modal === 'buy' || modal === 'add') && (
        <Panel
          title="Select variation"
          close={() => open(undefined)}
          foot={
            <button className={'pay-now ' + (modal === 'buy' ? 'buy-confirm' : '')} onClick={() => complete(modal === 'buy')}>
              {modal === 'buy' ? 'Buy Now' : 'Add to Cart'}
            </button>
          }
        >
          <div className="mobile-plan">
            <div className="row bottom">
              <img src={photo(p.country)} alt="" />
              <div>
                <h3>{productName(p)}</h3>
                <strong>RM {v.price}</strong>
                <span className="sub">{v.sku}</span>
              </div>
            </div>
            <Specs l={l} />
          </div>
        </Panel>
      )}
      {(modal === 'added' || modal === 'limit') && (
        <Panel
          title={modal === 'added' ? 'Added to cart' : 'Cart limit'}
          close={() => open(undefined)}
          foot={
            <>
              <button className="btn" onClick={() => open(undefined)}>
                Keep shopping
              </button>
              <button className="btn primary" onClick={() => go('cart')}>
                View cart
              </button>
            </>
          }
        >
          {modal === 'added' ? (
            <div className="spread">
              <Country p={p} />
              <b>× {qty}</b>
            </div>
          ) : (
            <p>You can add up to ten eSIMs per variation.</p>
          )}
          <p>
            {store.name} · {count(st.cart)} in cart
          </p>
        </Panel>
      )}
    </>
  );
}
