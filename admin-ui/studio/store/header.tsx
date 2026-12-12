import { useState, type FormEvent } from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Globe,
  Luggage,
  Package,
  Plane,
  Search,
  ShoppingBag,
  ShoppingCart,
  Store,
} from 'lucide-react';
import { Mark } from '../../src/ui.js';
import { Panel, useStudio } from '../common.js';
import { count, filters, shopCodes, shops, type Shop } from './model.js';

function Brand() {
  const {
    shopping: { web, lz },
  } = useStudio();
  if (web)
    return (
      <span className="web-brand">
        <Mark />
        eSIM <span>store</span>
      </span>
    );
  if (lz)
    return (
      <span className="lz-brand">
        <svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true">
          <path fill="#ff8831" d="m1 10 9-5 10 5 10-5 9 5-19 11Z" />
          <path fill="#ff5b13" d="m1 10 19 11v16L1 26Z" />
          <path fill="#ec1574" d="M39 10 20 21v16l19-11Z" />
        </svg>
        Lazada
      </span>
    );
  return (
    <span className="sh-brand">
      <svg width="34" height="37" viewBox="0 0 36 39" aria-hidden="true">
        <path d="M10 13V9a8 8 0 1 1 16 0v4" stroke="currentColor" strokeWidth="2.5" fill="none" />
        <path d="M1.5 10h33l-1.8 24c-.2 2.2-1.6 3.5-4 3.5H7c-2 0-3.7-1.3-3.9-3.5Z" fill="currentColor" />
        <path
          d="M23 17q-4-2.8-8-.8c-3 1.5-3.1 5 .8 6.6L20 24.5c6.4 2.2 3.2 10.8-7.6 5"
          stroke="#ee4d2d"
          fill="none"
          strokeLinecap="round"
          strokeWidth="2"
        />
      </svg>
      Shopee
    </span>
  );
}
export function Avatar({ code }: { code: Shop }) {
  const Icon = code === 'SP2' ? Luggage : code === 'WEB' ? Globe : Plane;
  return (
    <span className={'avatar ' + code}>
      <Icon size={25} />
    </span>
  );
}
export function SearchBox() {
  const {
    go,
    page,
    shopping: { st, web, store, update },
  } = useStudio();
  function submit(e: FormEvent) {
    e.preventDefault();
    update({ saved: false });
    if (page !== 'shop') go('shop');
    else document.querySelector('.grid-content')?.scrollIntoView({ behavior: 'smooth' });
  }
  return (
    <form className={web ? 'trip-search' : 'msearch'} onSubmit={submit}>
      {web && <Search size={20} />}
      <input
        type="search"
        autoComplete="off"
        value={st.q}
        aria-label="Search products"
        placeholder={web ? 'Search a destination' : 'Search ' + store.brand + ' for eSIMs'}
        onChange={(e) => update({ q: e.target.value })}
      />
      <button aria-label="Search">{web ? <ArrowRight size={20} /> : <Search size={19} />}</button>
    </form>
  );
}
export function Header() {
  const {
    go,
    page,
    shopping: { shop, store, st, web, update, switchShop, review, receipt },
  } = useStudio();
  const [menu, open] = useState(false);
  const n = count(st.cart);
  const home = () => {
    update(filters);
    go('shop');
  };
  function change(code: Shop) {
    open(false);
    if (code === shop) return;
    switchShop(code);
    review(undefined);
    receipt('');
    go(page === 'product' ? 'product' : page === 'cart' ? 'cart' : page === 'buyer' || page === 'history' ? 'history' : 'shop');
  }
  return (
    <header>
      <div className="retail-head">
        <div className="shopwrap head-inner">
          <button aria-label="Store home" onClick={home}>
            <Brand />
          </button>
          {web ? (
            <button className={'web-nav ' + (page === 'shop' || page === 'product' ? 'on' : '')} onClick={home}>
              Destinations
            </button>
          ) : (
            <SearchBox />
          )}
          <div className="head-right">
            <button className="my-nav" aria-label="My purchases" onClick={() => go('history')}>
              <Package size={17} />
              <span>{web ? 'My eSIMs' : 'My purchases'}</span>
            </button>
            <button className="basket" aria-label={'Cart (' + n + ')'} onClick={() => go('cart')}>
              {web ? <ShoppingBag size={23} /> : <ShoppingCart size={23} />}
              <span className="cart-num">{n}</span>
            </button>
            <span className="vline" />
            <button className="shop-switch" aria-haspopup="dialog" aria-label="Switch shop" onClick={() => open(true)}>
              <Store size={17} />
              <span>{store.title}</span>
              <ChevronDown size={15} />
            </button>
          </div>
        </div>
      </div>
      {menu && (
        <Panel title="Switch shop" close={() => open(false)}>
          <div className="switchList">
            {shopCodes.map((code) => (
              <button key={code} className={'switch-row ' + (code === shop ? 'chosen' : '')} onClick={() => change(code)}>
                <Avatar code={code} />
                <span className="grow">
                  <b>{shops[code].title}</b>
                  <span className="sub">
                    {shops[code].name} · {code}
                  </span>
                </span>
                {code === shop ? <Check size={20} /> : <ChevronRight size={16} />}
              </button>
            ))}
          </div>
          <p>Each shop has its own cart and orders. Switching from a product keeps the same plan selected.</p>
        </Panel>
      )}
    </header>
  );
}
