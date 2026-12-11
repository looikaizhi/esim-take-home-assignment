import { App, Badge, Button, ConfigProvider, Flex, Layout, Menu, Result, Space, Typography } from 'antd';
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

export function Root() {
  return (
    <ConfigProvider theme={{ token: { colorPrimary: '#0f766e', colorLink: '#0f766e', borderRadius: 6 } }}>
      <App>
        <Session />
      </App>
    </ConfigProvider>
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
  if (loggedIn === undefined) return null;
  if (!loggedIn) return <LoginPage onLoggedIn={() => setLoggedIn(true)} />;
  return <Pages onLogOut={() => void post('session/end').finally(() => setLoggedIn(false))} />;
}

function Pages({ onLogOut }: { onLogOut: () => void }) {
  const [page, id] = useRoute();
  const todo = useLoad<TodoEntry[]>('todo', 30);
  // What is left to do changes with what is done on the other pages.
  useEffect(() => void todo.reload(), [page, id, todo.reload]);

  const pages: Record<string, React.ReactNode> = {
    todo: <TodoPage todo={todo} />,
    orders: <OrdersPage id={id} />,
    refunds: <RefundsPage id={id} />,
    listings: <ListingsPage id={id} />,
    report: <ReportPage />,
  };
  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Layout.Header style={{ background: '#fff', borderBottom: '1px solid #e5e7eb', paddingInline: 24 }}>
        <Flex align="center" gap={24}>
          <Typography.Text strong style={{ fontSize: 16, whiteSpace: 'nowrap' }}>
            eSIM admin
          </Typography.Text>
          <Menu
            mode="horizontal"
            style={{ flex: 1, minWidth: 0, borderBottom: 'none' }}
            selectedKeys={[page]}
            onClick={({ key }) => go(key)}
            items={[
              { key: 'todo', label: <Space size={6}>To-do<Badge count={todo.data?.length ?? 0} size="small" /></Space> },
              { key: 'orders', label: 'Orders' },
              { key: 'refunds', label: 'Refunds' },
              { key: 'listings', label: 'Listings' },
              { key: 'report', label: 'Report' },
            ]}
          />
          <Button type="text" onClick={onLogOut}>
            Log out
          </Button>
        </Flex>
      </Layout.Header>
      <Layout.Content style={{ padding: 24, maxWidth: 1400, width: '100%', margin: '0 auto' }}>
        {pages[page] ?? <Result status="404" title="There is no such page" extra={<Button onClick={() => go('todo')}>To-do</Button>} />}
      </Layout.Content>
    </Layout>
  );
}
