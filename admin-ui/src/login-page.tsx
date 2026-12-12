import { Alert, Button, Form, Input } from 'antd';
import { ArrowRight, LockKeyhole } from 'lucide-react';
import { useState } from 'react';
import { post } from './client.js';
import { Brand, Mark } from './ui.js';

export function LoginPage({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const logIn = async ({ password }: { password: string }) => {
    setBusy(true);
    try {
      await post('session', { password });
      onLoggedIn();
    } catch (reason) {
      setError((reason as Error).message);
      setBusy(false);
    }
  };
  return (
    <>
      <header className="site-header">
        <div className="bar">
          <Brand />
        </div>
      </header>
      <main className="login panel">
        <Mark />
        <h1>Log in to eSIM admin</h1>
        <Form layout="vertical" onFinish={logIn} requiredMark={false}>
          <Form.Item name="password" label="Password" rules={[{ required: true, message: 'Enter the password' }]}>
            <Input.Password
              prefix={<LockKeyhole size={16} />}
              placeholder="Enter your password"
              autoFocus
              autoComplete="current-password"
            />
          </Form.Item>
          {error && <Alert type="error" title={error} showIcon style={{ marginBottom: 16 }} />}
          <Button type="primary" htmlType="submit" loading={busy} block>
            Log in <ArrowRight size={16} />
          </Button>
        </Form>
      </main>
    </>
  );
}
