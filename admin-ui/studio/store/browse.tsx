import { useState } from 'react';
import { ArrowUpRight, Check, Clock3, Globe, Heart, ListFilter, Mail, Plus, Search, Smartphone } from 'lucide-react';
import { Choice, Flag, Panel, destinations, useStudio } from '../common.js';
import { categories, filters, photo, places, productName, rm, type Listing } from './model.js';
import { Avatar, SearchBox } from './header.js';

function Voyage() {
  return (
    <>
      <section className="voyage">
        <img src={photo('TH')} alt="Longtail boats on the coast of Thailand" />
        <div className="hero-copy">
          <h1>Where to next?</h1>
          <p>Pick your destination and get a travel eSIM in minutes.</p>
          <SearchBox />
        </div>
      </section>
      <div className="promises">
        <div>
          <Mail size={19} />
          Digital delivery
        </div>
        <div>
          <Smartphone size={19} />
          Keep your number
        </div>
        <div>
          <Clock3 size={19} />
          60 days to activate
        </div>
      </div>
    </>
  );
}
function Saved() {
  const {
    shopping: { update, st, lz },
  } = useStudio();
  return (
    <button className="saved-btn" aria-pressed={st.saved} onClick={() => update({ ...filters, saved: !st.saved })}>
      <Heart size={lz ? 15 : 18} />
      {lz ? 'Saved' : 'Saved items'} ({st.likes.length})
    </button>
  );
}
function Seller() {
  const {
    shopping: { shop, store, st, lz, listings, update },
  } = useStudio();
  return (
    <>
      <section className={'seller-top ' + shop}>
        <div className="store-profile">
          <Avatar code={shop} />
          <div className="grow">
            <h1>{store.name}</h1>
            <span>
              {lz ? 'Digital travel store' : 'Malaysia'} · {listings.length} products
            </span>
          </div>
          <button className="follow" onClick={() => update({ follow: !st.follow })}>
            {st.follow ? (
              <>
                <Check size={15} />
                Following
              </>
            ) : (
              <>
                <Plus size={15} />
                Follow
              </>
            )}
          </button>
        </div>
        <div className="selling">
          <b>{lz ? 'Ready for takeoff.' : shop === 'SP2' ? 'One trip. One data plan.' : 'Travel eSIMs for Asia'}</b>
          <span>{lz ? 'Explore five destinations with a prepaid eSIM.' : 'Delivered digitally to your Shopee account'}</span>
        </div>
        {lz ? <img src={photo('beach')} alt="" /> : <Saved />}
      </section>
      <div className="category-row">
        {Object.entries(categories).map(([k, t]) => (
          <button key={k} className={'category ' + (st.cat === k ? 'active' : '')} onClick={() => update({ cat: k })}>
            {k === 'all' ? 'All products' : t}
          </button>
        ))}
        {lz && <Saved />}
      </div>
    </>
  );
}
function Places({ close }: { close?: () => void }) {
  const {
    shopping: { lz, st, update },
  } = useStudio();
  return (
    <>
      {Object.entries({ all: 'All destinations', ...destinations }).map(([k, t]) => (
        <button
          key={k}
          className={'place ' + (st.place === k ? 'checked' : '')}
          onClick={() => {
            update({ place: k });
            close?.();
          }}
        >
          {lz ? k === 'all' ? <Globe size={17} /> : <Flag place={k} /> : <i />}
          {t}
        </button>
      ))}
    </>
  );
}
export function Poster({ l }: { l: Listing }) {
  return (
    <div className="poster">
      <img src={photo(l.p.country)} alt="" />
      <div className="pst-top">
        <Flag place={l.p.country} />
        <span>eSIM</span>
      </div>
      <div className="pst-caption">
        <b>{destinations[l.p.country]}</b>
        <span>
          {l.p.daily ? 'Day pass' : 'Data plan'} · {l.duration}
        </span>
      </div>
    </div>
  );
}
export function Like({ l }: { l: Listing }) {
  const {
    shopping: { st, update },
  } = useStudio();
  const liked = st.likes.includes(l.key);
  return (
    <button
      className={'heart ' + (liked ? 'liked' : '')}
      aria-label={'Save ' + productName(l.p)}
      aria-pressed={liked}
      onClick={() => update({ likes: liked ? st.likes.filter((k) => k !== l.key) : [...st.likes, l.key] })}
    >
      <Heart size={18} />
    </button>
  );
}
function useOpen() {
  const {
    choose,
    go,
    shopping: { quantity },
  } = useStudio();
  return (l: Listing) => {
    choose(l.ps.find((x) => x.days === 3 && x.gb === 1) ?? l.p);
    quantity(1);
    go('product');
  };
}
export function Grid({ list }: { list: Listing[] }) {
  const open = useOpen();
  return (
    <div className="retail-grid">
      {list.map((l) => (
        <article key={l.key} className="retail-card">
          <button className="link-product" onClick={() => open(l)}>
            <Poster l={l} />
            <div className="retail-text">
              <div className="card-title">
                {productName(l.p)} · {l.size} · {l.duration}
              </div>
              <div className="price">
                <small>From</small>
                <small>RM</small>
                {(l.low / 100).toFixed(2)}
              </div>
              <span className="stock-info">{l.ps.length} options · Digital</span>
            </div>
          </button>
          <Like l={l} />
        </article>
      ))}
    </div>
  );
}
function TravelGrid({ groups }: { groups: Listing[][] }) {
  const open = useOpen();
  return (
    <div className="web-grid">
      {groups.map((group) => {
        const l = group[0]!,
          k = l.p.country;
        return (
          <button key={k} className="travel-card" onClick={() => open(l)}>
            <div className="travel-pic">
              <img src={photo(k)} alt="" />
              <span>
                <Flag place={k} />
              </span>
            </div>
            <div className="trip-body">
              <b>{destinations[k]}</b>
              <div className="spread">
                <span>
                  From <strong>{rm(Math.min(...group.map((x) => x.low)))}</strong>
                </span>
                <ArrowUpRight size={17} />
              </div>
            </div>
          </button>
        );
      })}
    </div>
  );
}
export function Browse() {
  const {
    shopping: { web, lz, st, listings, update },
  } = useStudio();
  const [modal, show] = useState(false);
  const terms = st.q.toLowerCase().trim().split(/ +/);
  const list = listings.filter(({ p, size, duration, key, ps }) => {
    if (
      (st.place !== 'all' && st.place !== p.country) ||
      (st.cat !== 'all' && (st.cat === 'daily') !== p.daily) ||
      (st.saved && !st.likes.includes(key))
    )
      return false;
    if (!st.q.trim()) return true;
    const text = [
      destinations[p.country],
      p.country,
      size,
      duration,
      key,
      p.daily ? 'daily day pass' : 'data plan fixed',
      'esim',
      ...new Set(ps.map((x) => (x.gb === null ? 'Unlimited' : x.gb + 'gb'))),
      ...new Set(ps.map((x) => x.days + 'days')),
    ]
      .join(' ')
      .toLowerCase()
      .replaceAll(' ', '');
    return terms.every((t) => text.includes(t));
  });
  if (st.sort !== 'default') list.sort((a, b) => (st.sort === 'low' ? a.low - b.low : b.low - a.low));
  const groups = places.map((k) => list.filter((l) => l.p.country === k)).filter((g) => g.length);
  const title = st.saved
    ? 'Saved items'
    : st.q
      ? 'Search results'
      : web
        ? 'Explore destinations'
        : st.place !== 'all'
          ? destinations[st.place]
          : lz
            ? 'Explore all plans'
            : 'All products';
  return (
    <>
      {web ? <Voyage /> : <Seller />}
      <div className="shelf">
        {!web && !lz && (
          <aside className="mfilter">
            <h3 className="row">
              <ListFilter size={18} />
              Filters
            </h3>
            <h4>Destination</h4>
            <Places />
            <h4>Plan type</h4>
            {Object.entries(categories).map(([k, t]) => (
              <button className={'place ' + (st.cat === k ? 'checked' : '')} key={k} onClick={() => update({ cat: k })}>
                <i />
                {t}
              </button>
            ))}
            <button className="clear-all" onClick={() => update(filters)}>
              Clear all
            </button>
          </aside>
        )}
        <section className="grid-content">
          {lz && (
            <div className="places">
              <Places />
            </div>
          )}
          <div className="product-head spread wrap">
            <h2>
              {title}
              <span className="count">{list.length}</span>
            </h2>
            <div className="row">
              {!web && !lz && (
                <button className="btn mobile-filter" onClick={() => show(true)}>
                  <ListFilter size={16} />
                  Filter
                </button>
              )}
              {web ? (
                <Choice title="Plan type" items={categories} value={st.cat} onPick={(cat) => update({ cat })} />
              ) : (
                <Choice
                  title="Sort products"
                  items={{ default: 'Recommended', low: 'Price low to high', high: 'Price high to low' }}
                  value={st.sort}
                  onPick={(sort) => update({ sort })}
                />
              )}
            </div>
          </div>
          {st.saved && (
            <button className="link bottom" onClick={() => update(filters)}>
              Show all products
            </button>
          )}
          {list.length === 0 ? (
            <div className="empty surface">
              <Search size={26} />
              <h3>No matching plans</h3>
              <p>Try another destination or plan type.</p>
              <button className="btn" onClick={() => update(filters)}>
                Show all
              </button>
            </div>
          ) : web ? (
            <TravelGrid groups={groups} />
          ) : (
            <Grid list={list} />
          )}
        </section>
      </div>
      {modal && (
        <Panel title="Destination" close={() => show(false)}>
          <div className="mfilter">
            <Places close={() => show(false)} />
          </div>
        </Panel>
      )}
    </>
  );
}
