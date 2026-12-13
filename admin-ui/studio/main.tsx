import { useEffect, useState, useRef, useCallback } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Activity,
  Server,
  Store,
  LayoutDashboard,
  CircleHelp,
  RotateCcw,
  SlidersHorizontal,
  Radio,
  LogOut,
  RefreshCw,
} from 'lucide-react';
import { get, post, whenLoggedOut } from '../src/client.js';
import { Theme, Mark } from '../src/ui.js';
import { LoginPage } from '../src/login-page.js';
import { AdminPages } from '../src/root.js';
import { ListingAction } from '../src/listings-page.js';
import { useRoute } from '../src/route.js';
import { Context, Panel, type Action, type Page, type Plan, type State, type Studio } from './common.js';
import type { Detail, Unit } from '../../demo/studio/controller.js';
import { Provider } from './provider.js';
import { Storefront } from './store/storefront.js';
import { useShopping, type Shop } from './store/model.js';
import { Mapping } from './mapping.js';
import { Details, Orders } from './orders.js';
import { Hub } from './hub.js';
import { Walkthrough, demoShop, demoSku, rulesFor, type Scenario, type Tour } from './walkthrough.js';
import './studio.css';
import './store/store.css';
import './hub.css';

const roles = [
  ['buyer', 'Storefront', Store],
  ['admin', 'Admin', LayoutDashboard],
  ['provider', 'Provider', Server],
] as const;
const providerTabs = [
  ['sim', 'Simulator', SlidersHorizontal],
  ['events', 'Event log', Activity],
] as const;
const adminPages = ['todo', 'orders', 'refunds', 'listings', 'report'];
const buyerPages = ['shop', 'product', 'cart', 'checkout', 'history', 'buyer'];
const sessionKey = 'esim-showcase';
const changeKey = 'esim-showcase-change';
function roleFor(page: string) {
  if (adminPages.includes(page)) return 'admin';
  if (buyerPages.includes(page)) return 'buyer';
  if (page === 'sim' || page === 'events') return 'provider';
  return 'hub';
}
function App() {
  const [session, login] = useState<boolean>();
  useEffect(() => {
    whenLoggedOut(() => login(false));
    get('session').then(
      () => login(true),
      () => login(false),
    );
  }, []);
  if (session === undefined) return null;
  if (!session) return <LoginPage onLoggedIn={() => login(true)} />;
  return <Workspace logout={() => login(false)} />;
}

type Saved = {
  runId: string;
  tour?: Tour;
  order: string;
  shop: Shop;
  sku: string;
  qty: number;
  filter: string;
  checkout?: ReturnType<typeof useShopping>['invoice'];
};
function savedView(): Partial<Saved> {
  try {
    return JSON.parse(sessionStorage.getItem(sessionKey) ?? '{}');
  } catch {
    return {};
  }
}
function Workspace({ logout }: { logout: () => void }) {
  const [saved] = useState(savedView);
  const [route, id] = useRoute();
  const role = location.hash ? roleFor(route) : 'hub';
  const page: Page = role === 'hub' ? 'hub' : (route as Page);
  const [state, set] = useState<State>(),
    [plans, catalogue] = useState<Plan[]>([]);
  const [sku, choose] = useState(saved.sku ?? demoSku),
    [selected, select] = useState(saved.order ?? '');
  const [filter, search] = useState(saved.filter ?? ''),
    [busy, wait] = useState(false),
    [note, alert] = useState('');
  const [panel, open] = useState<'guide' | 'reset' | Scenario>();
  const [tour, guide] = useState<Tour | undefined>(saved.tour);
  const [dialog, show] = useState<{ kind: Parameters<Studio['showDialog']>[0]; unit: Unit }>();
  const [revision, bump] = useState(0),
    [remote, refreshAdmin] = useState(0);
  const shopping = useShopping(plans);
  const base = useRef({ provider: 'sim', buyer: 'shop', admin: '/todo' });
  const generation = useRef(0),
    saving = useRef(false);
  const jump = (hash: string) => {
    location.hash = hash;
    window.scrollTo(0, 0);
  };
  const go = (p: Page) => jump(adminPages.includes(p) ? '/' + p : p);
  const currentOrder = page === 'orders' && id ? state?.orders.find((o) => o.internal === id) : undefined;
  const order = currentOrder?.id ?? (state?.orders.some((o) => o.id === selected) ? selected : (state?.orders[0]?.id ?? ''));
  const inspect = (key: string) => {
    const row = state?.orders.find((o) => o.id === key);
    if (row) {
      select(key);
      jump('/orders/' + row.internal);
    }
  };
  const focus = page === 'hub' ? (tour ? tour.order : state?.orders[0]?.id) : page === 'buyer' || currentOrder ? order : tour?.order;
  const [loaded, load] = useState<{ data: Detail; revision: number }>();
  const detail = loaded?.revision === revision && loaded.data.id === focus ? loaded.data : undefined;
  const runId = useRef(saved.runId);
  function clear() {
    shopping.reset();
    select('');
    choose(demoSku);
    search('');
    guide(undefined);
    show(undefined);
    open(undefined);
    load(undefined);
    base.current = { provider: 'sim', buyer: 'shop', admin: '/todo' };
  }
  useEffect(() => {
    if (!state) return;
    if (runId.current && runId.current !== state.runId) {
      clear();
      if (role === 'buyer') go('shop');
      else if (role === 'admin' && id) go(page);
    }
    runId.current = state.runId;
  }, [state?.runId]);
  useEffect(() => {
    if (!state) return;
    const view: Saved = {
      runId: state.runId,
      tour,
      order,
      shop: shopping.shop,
      sku,
      qty: shopping.qty,
      filter,
      checkout: tour && !tour.order && !shopping.invoice?.fromCart ? shopping.invoice : undefined,
    };
    sessionStorage.setItem(sessionKey, JSON.stringify(view));
  }, [state?.runId, tour, order, shopping.shop, sku, shopping.qty, filter, shopping.invoice]);
  useEffect(() => {
    if (saved.shop) shopping.switchShop(saved.shop);
    if (saved.qty) shopping.quantity(saved.qty);
    if (saved.checkout) shopping.review(saved.checkout);
  }, []);
  useEffect(() => {
    show(undefined);
    if (role !== 'hub') base.current[role] = location.hash.slice(1);
    if (currentOrder) select(currentOrder.id);
    if (role !== 'admin')
      document.title = (role === 'hub' ? 'Demo Hub' : role === 'buyer' ? shopping.store.name : 'Provider') + ' · eSIM';
    window.scrollTo(0, 0);
  }, [page, id, currentOrder?.id, shopping.shop]);
  useEffect(() => {
    if (!focus || !state?.orders.some((row) => row.id === focus)) return;
    let valid = true;
    get<Detail>('studio/orders/' + encodeURIComponent(focus)).then(
      (data) => {
        if (valid) load({ data, revision });
      },
      (e) => {
        if (valid) alert(e.message);
      },
    );
    return () => {
      valid = false;
    };
  }, [focus, revision]);
  const refresh = useCallback(async () => {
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
  }, []);
  useEffect(() => {
    void refresh();
    const onFocus = () => {
      if (!document.querySelector('dialog[open],.ant-modal-wrap,.ant-drawer-open')) void refresh();
    };
    const onChange = (e: StorageEvent) => {
      if (e.key === changeKey) {
        void refresh();
        refreshAdmin((n) => n + 1);
      }
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('storage', onChange);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('storage', onChange);
    };
  }, [refresh]);
  async function run(action: Action) {
    if (saving.current) return false;
    saving.current = true;
    generation.current++;
    wait(true);
    try {
      const next = await post<State & { order?: string }>('studio/action', action);
      set(next);
      bump((x) => x + 1);
      if (next.order) {
        select(next.order);
        const found = next.orders.find((o) => o.id === next.order);
        if (found) {
          base.current.admin = '/orders/' + found.internal;
          if (action.type === 'phone') {
            shopping.switchShop(found.shop);
            shopping.receipt('');
            base.current.buyer = 'buyer';
          }
        }
      }
      if (action.type === 'checkout' || action.type === 'pay') {
        if (tour && !tour.order && next.order) guide({ ...tour, order: next.order });
        shopping.receipt(next.order ?? '');
        search('');
        base.current.provider = 'sim';
        go('buyer');
      }
      if (action.type === 'queue' && action.rules.length) base.current.buyer = 'shop';
      if (action.type === 'card' && action.action === 'request') {
        const row = next.orders.find((o) => o.id === order);
        if (row) base.current.admin = '/orders/' + row.internal;
      }
      if (action.type === 'reset') {
        runId.current = next.runId;
        clear();
        go('hub');
      }
      localStorage.setItem(changeKey, crypto.randomUUID());
      return true;
    } catch (e) {
      alert((e as Error).message);
      return false;
    } finally {
      saving.current = false;
      wait(false);
    }
  }

  async function start(s: Scenario) {
    open(undefined);
    const shop = demoShop(s);
    const product = plans.find((p) => p.variations.some((v) => v.sku === demoSku));
    if (!product?.variations.some((v) => v.shop === shop && v.listed && v.price))
      return alert('This walkthrough needs the China 1 GB/day, 3-day plan in stock.');
    if (!(await run({ type: 'queue', rules: rulesFor(s) }))) return;
    guide({ scenario: s });
    choose(demoSku);
    shopping.switchShop(shop);
    shopping.quantity(3);
    shopping.review(undefined);
    shopping.receipt('');
    base.current.admin = '/todo';
    base.current.provider = 'sim';
    search('');
    go('product');
  }
  function resume() {
    if (tour?.order) return inspect(tour.order);
    if (tour && shopping.invoice?.shop === shopping.shop) return go('checkout');
    if (tour) {
      shopping.switchShop(demoShop(tour.scenario));
      choose(demoSku);
      shopping.quantity(3);
    }
    go('product');
  }
  async function end(finish: boolean) {
    if (!tour?.order && state?.queue.length && !(await run({ type: 'queue', rules: [] }))) return;
    guide(undefined);
    if (finish) go('hub');
  }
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
  const plan = plans.find((p) => p.variations.some((v) => v.sku === sku)) ?? plans[0];
  if (!state || !plan)
    return (
      <div className="demo-surface">
        <main>
          <p>Loading the demo…</p>
          {error}
        </main>
      </div>
    );
  return (
    <Context.Provider
      value={{
        state,
        plans,
        plan,
        shopping,
        order,
        select,
        go,
        page,
        inspecting: !!currentOrder,
        revision,
        filter,
        search,
        run,
        detail,
        refresh,
        inspect,
        choose: (p) => choose(p.variations.find((v) => v.shop === 'WEB')!.sku),
        locate: (iccid) => {
          search(iccid);
          go('sim');
        },
        showDialog: (kind, unit) => show({ kind, unit }),
      }}
    >
      <div className="demo-surface">
        <div id="demo">
          <div className="demo-inner">
            <button className="row hubname" aria-label="Demo Hub" onClick={() => go('hub')}>
              <Mark />
              <b>Demo Hub</b>
            </button>
            <div className="rolebar">
              {roles.map(([r, t, I]) => (
                <button key={r} className="row" aria-current={role === r ? 'page' : undefined} onClick={() => jump(base.current[r])}>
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
                    .then(() => {
                      sessionStorage.removeItem(sessionKey);
                      logout();
                    })
                    .catch((e) => alert(e.message))
                }
              >
                <LogOut size={15} />
              </button>
            </div>
          </div>
          {tour && role !== 'hub' && <Walkthrough tour={tour} resume={resume} end={end} />}
        </div>
        {role === 'hub' && (
          <Hub start={(s) => (tour || state.queue.length ? open(s) : void start(s))} resume={resume} tour={tour?.scenario} />
        )}
        {role === 'buyer' && <Storefront />}
        {role === 'provider' && (
          <>
            <header>
              <div className="bar">
                <a className="logo" href="#sim">
                  <Mark />
                  eSIM<span>provider</span>
                </a>
                <nav>
                  {providerTabs.map(([p, t, I]) => (
                    <a className="navitem" key={p} href={'#' + p} aria-current={p === page ? 'page' : undefined}>
                      <I size={17} />
                      {t}
                    </a>
                  ))}
                </nav>
                <div className="meta">
                  <span className="sandbox">
                    <Radio size={15} />
                    Mock provider
                  </span>
                  <button className="icon" aria-label="Refresh" onClick={() => void refresh()}>
                    <RefreshCw size={16} />
                  </button>
                </div>
              </div>
            </header>
            <main>
              <Provider key={page} />
            </main>
          </>
        )}
        {panel === 'guide' ? (
          <Panel title="Demo guide" close={() => open(undefined)}>
            <div>
              <h3>Follow one order</h3>
              <p>
                Choose Start full demo in Demo Hub. Follow the green bar to purchase three eSIMs, replay the order, use one card and
                refund it.
              </p>
            </div>
            <div>
              <h3>Explore freely</h3>
              <p>
                Compare shops at the top right of Storefront. Queue faults in Provider before a purchase. In Admin, open an order for
                fulfilment checks, settlement and the ledger.
              </p>
            </div>
            <p className="note">
              Local PostgreSQL and real order processing. Payments, marketplaces, provider and data usage are simulated. Reset starts a
              fresh run without deleting saved records.
            </p>
          </Panel>
        ) : panel === 'reset' ? (
          <Panel
            title="Start a new run?"
            close={() => open(undefined)}
            foot={
              <button className="btn danger" onClick={() => void run({ type: 'reset' })}>
                Reset demo
              </button>
            }
          >
            <p>Clear carts, walkthroughs, queued rules and the visible session across tabs. Admin keeps the database history.</p>
          </Panel>
        ) : panel ? (
          <Panel
            title="Start another walkthrough?"
            close={() => open(undefined)}
            foot={
              <button className="btn primary" onClick={() => void start(panel)}>
                Start walkthrough
              </button>
            }
          >
            <p>This replaces the guide and queued provider rules. Existing orders stay in the session.</p>
          </Panel>
        ) : null}
        {dialog && detail && (
          <Details
            dialog={dialog.kind}
            close={() => show(undefined)}
            o={detail}
            u={dialog.unit}
            p={plans.find((p) => p.variations.some((v) => v.sku === dialog.unit.sku))}
          />
        )}
        {busy && (
          <Panel title="Processing…" close={() => {}}>
            <p>Waiting for the local server. A timeout scenario can take over ten seconds.</p>
          </Panel>
        )}
        {error}
      </div>
      {role === 'admin' && (
        <ListingAction.Provider value={(key) => <Mapping sku={key} />}>
          <AdminPages
            key={remote}
            orderView={
              currentOrder ? (
                <div className="demo-surface demo-order">
                  <Orders key={order} />
                </div>
              ) : undefined
            }
          />
        </ListingAction.Provider>
      )}
    </Context.Provider>
  );
}
createRoot(document.getElementById('root')!).render(
  <Theme>
    <App />
  </Theme>,
);
