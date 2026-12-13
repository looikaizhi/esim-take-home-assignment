import { ArrowLeft, ChevronRight, CircleCheck, Package, Send, ShoppingCart, Store, Trash2, Wallet } from 'lucide-react';
import { useStudio, destinations, Field, label, short, time, variation } from '../common.js';
import { cents, count, photo, productName, rm, total, type Line } from './model.js';
import { Counter } from './product.js';

export function History() {
  const {
    state,
    select,
    go,
    shopping: { web, products, shop, receipt },
  } = useStudio();
  const orders = state.orders.filter((x) => x.shop === shop);
  return (
    <>
      <div className="cart-top">
        <h1>{web ? 'My eSIMs' : 'My Purchases'}</h1>
      </div>
      {orders.length ? (
        <div className="order-history">
          {orders.map((x) => {
            const p = products.get(x.sku);
            return (
              <button
                key={x.id}
                className="history-link"
                onClick={() => {
                  receipt('');
                  select(x.id);
                  go('buyer');
                }}
              >
                <div className="row">
                  {p && <img src={photo(p.country)} alt="" />}
                  <div className="grow">
                    <b>
                      {short(x.id)} · {p ? destinations[p.country] : x.sku}
                      {x.lines > 1 ? ' + ' + (x.lines - 1) + ' more' : ''}
                    </b>
                    <span className="sub">
                      {x.count} eSIM{x.count === 1 ? '' : 's'} · {time(x.at)}
                    </span>
                  </div>
                  <strong>RM {x.amount}</strong>
                  <ChevronRight size={16} />
                </div>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="empty order-box">
          <Package size={30} />
          <h2>No orders in this shop yet</h2>
          <button className="btn primary" onClick={() => go('shop')}>
            Browse products
          </button>
        </div>
      )}
    </>
  );
}

export function Cart({ checkout }: { checkout: boolean }) {
  const {
    go,
    run,
    choose,
    shopping: { shop, st, web, lz, store, invoice, review, products, quantity, update },
  } = useStudio();
  const items = checkout ? invoice!.lines : st.cart;
  function price(x: Line) {
    const p = products.get(x.sku),
      v = p && variation(p, shop);
    return v?.listed ? v.price : null;
  }
  const selected = checkout ? invoice!.lines : items.filter((x) => x.selected).map((x) => ({ ...x, price: price(x) ?? '0.00' }));
  const valid = selected.every((x) => x.price === price(x));
  const n = count(selected);
  function edit(line: Line, patch: Partial<Line>) {
    update({ cart: items.map((x) => (x === line ? { ...x, ...patch } : x)) });
  }
  async function next() {
    if (!checkout) {
      review({ shop, lines: selected, request: crypto.randomUUID(), fromCart: true });
      go('checkout');
      return;
    }
    if (!invoice || invoice.shop !== shop) return;
    const ok = await run({
      type: 'checkout',
      shop,
      request: invoice.request,
      lines: invoice.lines.map(({ sku, price, qty }) => ({ sku, price, qty })),
    });
    if (ok) {
      if (invoice.fromCart) update({ cart: st.cart.filter((x) => !x.selected) });
      review(undefined);
    }
  }
  return (
    <>
      <div className="cart-top">
        <button className="link" onClick={() => go(checkout ? (invoice?.fromCart ? 'cart' : 'product') : 'shop')}>
          <ArrowLeft size={16} />
          {checkout ? (invoice?.fromCart ? 'Back to cart' : 'Back to product') : 'Continue shopping'}
        </button>
        <h1>{checkout ? 'Checkout' : 'Shopping cart'}</h1>
      </div>
      {!items.length ? (
        <div className="empty order-box">
          <ShoppingCart size={35} />
          <h2>Your cart is empty</h2>
          <p>Browse plans from {store.name}.</p>
          <button className="btn primary" onClick={() => go('shop')}>
            Shop now
          </button>
        </div>
      ) : (
        <div className="checkout-layout">
          <div className="stack">
            {checkout && (
              <section className="order-box delivery-row">
                <Send size={22} />
                <div>
                  <h3>Digital delivery</h3>
                  <p>
                    {web ? 'Available in My eSIMs' : 'Sent to your ' + store.brand + ' chat'} after purchase. No shipping address
                    needed.
                  </p>
                </div>
              </section>
            )}
            <section className="order-box cart-contents">
              <div className="shop-label">
                {!checkout && (
                  <input
                    type="checkbox"
                    aria-label="Select all"
                    checked={items.every((x) => x.selected)}
                    onChange={(e) => update({ cart: items.map((x) => ({ ...x, selected: e.target.checked })) })}
                  />
                )}
                <Store size={18} />
                <b>{store.name}</b>
              </div>
              {items.map((x) => {
                const p = products.get(x.sku),
                  unit = price(x);
                return (
                  <div key={x.sku} className="cart-line">
                    {!checkout && (
                      <input
                        aria-label={'Select ' + x.sku}
                        type="checkbox"
                        checked={x.selected}
                        onChange={(e) => edit(x, { selected: e.target.checked })}
                      />
                    )}
                    {p && <img src={photo(p.country)} alt="" />}
                    <div className="grow">
                      {p && (
                        <>
                          <button
                            className="cart-title"
                            disabled={!unit}
                            onClick={() => {
                              choose(p);
                              quantity(x.qty);
                              go('product');
                            }}
                          >
                            {productName(p)}
                          </button>
                          <span className="sub">{label(p)}</span>
                        </>
                      )}
                      <span className="sub id">{x.sku}</span>
                    </div>
                    <div className="line-amount">
                      {checkout ? '× ' + x.qty : <Counter n={x.qty} change={(qty) => edit(x, { qty })} />}
                    </div>
                    <b>{unit ? rm(cents(unit) * x.qty) : 'Unavailable'}</b>
                    {!checkout && (
                      <button className="icon" aria-label="Remove" onClick={() => update({ cart: items.filter((l) => l !== x) })}>
                        <Trash2 size={16} />
                      </button>
                    )}
                  </div>
                );
              })}
            </section>
            {checkout && (
              <section className="order-box delivery-row">
                <Wallet size={22} />
                <div className="grow">
                  <h3>Payment method</h3>
                  <p>{web ? 'Demo card' : lz ? 'Lazada Wallet · Demo' : 'ShopeePay · Demo'}</p>
                </div>
                <CircleCheck size={20} />
              </section>
            )}
          </div>
          <form
            id="place-order"
            className="bill order-box"
            onSubmit={(e) => {
              e.preventDefault();
              if (valid && n && selected.length <= 100) void next();
            }}
          >
            <h2>Order summary</h2>
            <dl>
              <Field name={'Subtotal (' + n + ')'}>{rm(total(selected))}</Field>
              <Field name="Digital delivery">Free</Field>
            </dl>
            <div className="spread">
              <h3>Total</h3>
              <strong>{rm(total(selected))}</strong>
            </div>
            <button
              className={'pay-now ' + (checkout ? 'submit-order' : '')}
              disabled={!valid || n === 0 || selected.length > 100}
              type="submit"
            >
              {checkout ? (web ? 'Simulate payment' : 'Place Order') : 'Checkout (' + n + ')'}
            </button>
            <p>
              {!valid
                ? 'Availability or pricing changed. Review your selection.'
                : selected.length > 100
                  ? 'Choose at most 100 variations at once.'
                  : checkout
                    ? 'Simulated payment only. No money will be charged.'
                    : 'Prices are in Malaysian ringgit.'}
            </p>
          </form>
        </div>
      )}
    </>
  );
}
