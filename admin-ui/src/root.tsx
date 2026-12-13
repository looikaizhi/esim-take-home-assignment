import { Button, Result, Spin } from 'antd';
import { ChartColumn, Inbox, LogOut, Package, RotateCcw, ShoppingBag } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { TodoEntry } from '../../src/admin/api.js';
import { get, post, useLoad, whenLoggedOut } from './client.js';
import { ListingsPage } from './listings-page.js';
import { LoginPage } from './login-page.js';
import { OrdersPage } from './orders-page.js';
import { RefundsPage } from './refunds-page.js';
import { ReportPage } from './report-page.js';
import { go, useRoute } from './route.js';
import { TodoPage } from './todo-page.js';
import { Brand, Count, Theme } from './ui.js';
import './admin.css';

export function Root() {
  return (
    <Theme>
      <Session />
    </Theme>
  );
}

function Session() {
  const [loggedIn, setLoggedIn] = useState<boolean>();
  useEffect(() => {
    whenLoggedOut(() => setLoggedIn(false));
    get('session').then(
      () => setLoggedIn(true),
      () => setLoggedIn(false),
    );
  }, []);
  if (loggedIn === undefined) return <Spin fullscreen />;
  if (!loggedIn) return <LoginPage onLoggedIn={() => setLoggedIn(true)} />;
  return <AdminPages onLogOut={() => void post('session/end').finally(() => setLoggedIn(false))} />;
}

const navigation = [
  ['todo', 'To-do', Inbox],
  ['orders', 'Orders', ShoppingBag],
  ['refunds', 'Refunds', RotateCcw],
  ['listings', 'Listings', Package],
  ['report', 'Report', ChartColumn],
] as const;

export function AdminPages({ onLogOut, orderView }: { onLogOut?: () => void; orderView?: React.ReactNode }) {
  const [page, id] = useRoute();
  const todo = useLoad<TodoEntry[]>('todo', 30);
  useEffect(() => void todo.reload(), [page, id, todo.reload]);
  useEffect(() => {
    document.title = (navigation.find(([key]) => key === page)?.[1] ?? 'Page not found') + ' · eSIM admin';
    window.scrollTo(0, 0);
  }, [page]);
  const pages: Record<string, React.ReactNode> = {
    todo: <TodoPage todo={todo} />,
    orders: orderView ?? <OrdersPage id={id} />,
    refunds: <RefundsPage id={id} />,
    listings: <ListingsPage id={id} />,
    report: <ReportPage />,
  };
  return (
    <>
      <header className="site-header">
        <div className="bar">
          <Brand />
          <nav aria-label="Main">
            {navigation.map(([key, label, Icon]) => (
              <a key={key} href={`#/${key}`} aria-current={page === key ? 'page' : undefined}>
                <Icon size={17} />
                {label}
                {key === 'todo' && !!todo.data?.length && <Count>{todo.data.length}</Count>}
              </a>
            ))}
          </nav>
          {onLogOut && (
            <button className="logout" onClick={onLogOut} aria-label="Log out">
              <LogOut size={17} />
              <span>Log out</span>
            </button>
          )}
        </div>
      </header>
      <main className="page">
        {Object.hasOwn(pages, page) ? (
          pages[page]
        ) : (
          <Result status="404" title="Page not found" extra={<Button onClick={() => go('todo')}>Back to To-do</Button>} />
        )}
      </main>
    </>
  );
}
