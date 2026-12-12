import { useEffect, useState, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Activity,
  ClipboardList,
  Server,
  Store,
  LayoutDashboard,
  CircleHelp,
  RotateCcw,
  ShoppingBag,
  LibraryBig,
  CardSim,
  SlidersHorizontal,
  FlaskConical,
  Radio,
  LogOut,
  RefreshCw,
} from 'lucide-react';
import { get, post, whenLoggedOut } from '../src/client.js';
import { Theme, Mark } from '../src/ui.js';
import { LoginPage } from '../src/login-page.js';
import { Context, Panel, type Action, type Page, type Plan, type State } from './common.js';
import { Provider } from './provider.js';
import { Storefront } from './store/storefront.js';
import { useShopping } from './store/model.js';
import { Listings } from './catalogue.js';
import { Orders } from './orders.js';
import '../src/admin.css';
import './studio.css';
import './store/store.css';

const tabs = {
  provider: [
    ['sim', 'Simulator', SlidersHorizontal],
    ['events', 'Event log', Activity],
  ],
  buyer: [
    ['shop', 'Shop plans', ShoppingBag],
    ['product', 'Plan details', ShoppingBag],
    ['cart', 'Shopping cart', ShoppingBag],
    ['checkout', 'Checkout', ShoppingBag],
    ['history', 'My purchases', CardSim],
    ['buyer', 'Order details', CardSim],
  ],
  admin: [
    ['orders', 'Orders', ClipboardList],
    ['listings', 'Listings', LibraryBig],
  ],
} as const;
const roles = [
  ['provider', 'Provider', Server],
  ['buyer', 'Storefront', Store],
  ['admin', 'Admin', LayoutDashboard],
] as const;
function current() {
  return (
    Object.values(tabs)
      .flat()
      .find((t) => t[0] === location.hash.slice(1))?.[0] ?? 'sim'
  );
}
function App() {
  const [session, login] = useState<boolean>(),
    [state, set] = useState<State>(),
    [plans, catalogue] = useState<Plan[]>([]),
    [sku, choose] = useState('WEB-CN-DAY-1GB-03D');
  const [page, show] = useState<Page>(current),
    [order, select] = useState(''),
    [filter, search] = useState(''),
    [busy, wait] = useState(false);
  const [note, alert] = useState(''),
    [panel, open] = useState(''),
    [revision, bump] = useState(0);
  const shopping = useShopping(plans);
  const generation = useRef(0),
    saving = useRef(false);
  const role = roles.find(([r]) => tabs[r].some(([p]) => p === page))![0];
  const base = useRef<Record<typeof role, Page>>({ provider: 'sim', buyer: 'shop', admin: 'orders' });
  const go = (p: Page) => {
    window.scrollTo(0, 0);
    location.hash = p;
    show(p);
  };
  const clear = () => {
    shopping.reset();
    login(false);
    set(undefined);
    catalogue([]);
    open('');
    select('');
    alert('');
    generation.current++;
  };
  useEffect(() => {
    whenLoggedOut(clear);
    get('session').then(
      () => login(true),
      () => login(false),
    );
    const navigate = () => show(current());
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);
  useEffect(() => {
    base.current[role] = page;
    window.scrollTo(0, 0);
    document.title = 'eSIM · ' + tabs[role].find(([p]) => p === page)?.[1];
  }, [page, role]);
  const refresh = async () => {
    if (saving.current) return;
    const request = ++generation.current;
    try {
      const [next, options] = await Promise.all([get<State>('studio/state'), get<Plan[]>('studio/catalogue')]);
      if (request !== generation.current) return;
      set(next);
      catalogue(options);
      bump((x) => x + 1);
    } catch (e) {
      if (request === generation.current) alert((e as Error).message);
    }
  };
  useEffect(() => {
    if (!session) return;
    void refresh();
    const focus = () => {
      if (!document.querySelector('dialog[open]')) void refresh();
    };
    window.addEventListener('focus', focus);
    return () => window.removeEventListener('focus', focus);
  }, [session]);
  async function run(action: Action) {
    if (saving.current) return false;
    saving.current = true;
    generation.current++;
    wait(true);
    alert('');
    try {
      const next = await post<State & { order?: string }>('studio/action', action);
      set(next);
      bump((x) => x + 1);
      if (next.order) select(next.order);
      if (action.type === 'phone' && next.order) {
        const found = next.orders.find((x) => x.id === next.order);
        if (found) shopping.switchShop(found.shop);
        shopping.receipt('');
        base.current.admin = 'orders';
        base.current.buyer = 'buyer';
      }
      if (action.type === 'pay' || action.type === 'checkout') {
        shopping.receipt(next.order ?? '');
        search('');
        base.current.admin = 'orders';
        base.current.provider = 'sim';
        go('buyer');
      }
      if (action.type === 'queue' && action.rules.length) base.current.buyer = 'shop';
      if (action.type === 'card' && action.action === 'request') base.current.admin = 'orders';
      if (action.type === 'reset') {
        search('');
        shopping.reset();
        select('');
        choose('WEB-CN-DAY-1GB-03D');
        base.current = { provider: 'sim', buyer: 'shop', admin: 'orders' };
        go('sim');
      }
      return true;
    } catch (e) {
      alert((e as Error).message);
      return false;
    } finally {
      saving.current = false;
      wait(false);
    }
  }
  if (session === undefined) return null;
  if (!session) return <LoginPage onLoggedIn={() => login(true)} />;
  const plan = plans.find((p) => p.variations.some((v) => v.sku === sku)) ?? plans[0];
  const error = note && (
    <Panel
      title="Could not complete action"
      close={() => {
        alert('');
        void refresh();
      }}
    >
      <p>{note}</p>
    </Panel>
  );
  if (!state || !plan)
    return (
      <main>
        <p>Loading the demo…</p>
        {error}
      </main>
    );
  return (
    <Context.Provider
      value={{
        state,
        shopping,
        plans,
        plan,
        choose: (p) => choose(p.variations.find((v) => v.shop === 'WEB')!.sku),
        go,
        page,
        revision,
        filter,
        search,
        locate: (iccid) => {
          search(iccid);
          go('sim');
        },
        order: state.orders.some((o) => o.id === order) ? order : state.orders[0]?.id ?? '',
        select,
        run,
      }}
    >
      <div id="demo">
        <div className="demo-inner">
          <span className="row offline">
            <FlaskConical size={15} />
            <span>Local demo</span>
          </span>
          <div className="rolebar">
            {roles.map(([r, t, I]) => (
              <button key={r} className="row" aria-current={role === r ? 'page' : undefined} onClick={() => go(base.current[r])}>
                <I size={15} />
                {t}
              </button>
            ))}
          </div>
          <div className="row demo-tools">
            <button className="row" aria-label="Guide" onClick={() => open('guide')}>
              <CircleHelp size={16} />
              <span>Guide</span>
            </button>
            <button className="row" aria-label="Reset" onClick={() => open('reset')}>
              <RotateCcw size={15} />
              <span>Reset</span>
            </button>
            <button
              aria-label="Log out"
              onClick={() =>
                void post('session/end')
                  .then(clear)
                  .catch((e) => alert(e.message))
              }
            >
              <LogOut size={15} />
            </button>
          </div>
        </div>
      </div>
      {role === 'buyer' ? (
        <Storefront />
      ) : (
        <>
          <header>
            <div className="bar">
              <a className="logo" href={'#' + tabs[role][0][0]}>
                <Mark />
                eSIM<span>{role}</span>
              </a>
              <nav>
                {tabs[role].map(([p, t, I]) => (
                  <a className="navitem" key={p} href={'#' + p} aria-current={p === page ? 'page' : undefined}>
                    <I size={17} />
                    {t}
                  </a>
                ))}
              </nav>
              <div className="meta">
                {role === 'provider' ? (
                  <span className="sandbox">
                    <Radio size={15} />
                    Mock provider
                  </span>
                ) : (
                  <a href="/admin/" target="_blank" rel="noreferrer">
                    Full admin ↗
                  </a>
                )}
                <button className="icon" aria-label="Refresh" onClick={() => void refresh()}>
                  <RefreshCw size={16} />
                </button>
              </div>
            </div>
          </header>
          <main>{role === 'provider' ? <Provider key={page} /> : page === 'listings' ? <Listings /> : <Orders key={page} />}</main>
        </>
      )}
      {panel === 'guide' && (
        <Panel wide title="Demo guide" close={() => open('')}>
          <p className="note">
            Local PostgreSQL and real order processing. The provider, payments and data usage are simulated. Each action runs the
            relevant jobs.
          </p>
          <div>
            <h3>1. Compare channel listings</h3>
            <p>
              Open Admin → Listings. Pick a variation to see its SKU, pricing and mapping. In Storefront, use the shop menu at the top
              right to compare the same plan on the website, Shopee and Lazada. Each shop keeps its own cart and orders.
            </p>
          </div>
          <div>
            <h3>2. Queue duplicate webhooks</h3>
            <p>
              Apply one rule in Provider. On the website, choose China and purchase three 1 GB/day, 3-day eSIMs in Storefront. The rule
              affects one unit.
            </p>
          </div>
          <div>
            <h3>3. Check the order</h3>
            <p>
              In Admin, inspect five issuance callbacks, three deliveries and three costs. Replay the paid order and compare counts.
            </p>
          </div>
          <div>
            <h3>4. Refund one eSIM</h3>
            <p>
              Follow a card’s Provider link. Install it and start use. Request a refund in My eSIMs, approve it in Admin and record the
              USD credit separately. Check the two remaining codes.
            </p>
          </div>
          <p>For timeouts and lost notifications, use Run scheduled step in Admin to bring the retry or lookup forward.</p>
        </Panel>
      )}
      {panel === 'reset' && (
        <Panel
          title="Start a new run?"
          close={() => open('')}
          foot={
            <button className="btn danger" onClick={() => void run({ type: 'reset' }).then((ok) => ok && open(''))}>
              Reset demo
            </button>
          }
        >
          <p>
            Clear this tab’s carts and the simulator’s queue, events and visible orders for all tabs. Saved database records are kept.
          </p>
        </Panel>
      )}
      {busy && (
        <Panel title="Processing…" close={() => {}}>
          <p>Waiting for the local server. A timeout scenario can take over ten seconds.</p>
        </Panel>
      )}
      {error}
    </Context.Provider>
  );
}
createRoot(document.getElementById('root')!).render(
  <Theme>
    <App />
  </Theme>,
);
