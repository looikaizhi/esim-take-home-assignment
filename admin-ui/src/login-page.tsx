import { Alert, Button, Card, Flex, Form, Input, Typography } from 'antd';
import { useState } from 'react';
import { post } from './client.js';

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
    <Flex align="center" justify="center" style={{ minHeight: '100vh', padding: 16 }}>
      <Card style={{ width: 360 }}>
        <Typography.Title level={3} style={{ marginTop: 0 }}>
          eSIM admin
        </Typography.Title>
        <Form layout="vertical" onFinish={(values: { password: string }) => void logIn(values)}>
          <Form.Item name="password" label="Password" rules={[{ required: true, message: 'Enter the password' }]}>
            <Input.Password autoFocus autoComplete="current-password" />
          </Form.Item>
          {error && <Alert type="error" title={error} showIcon style={{ marginBottom: 16 }} />}
          <Button type="primary" htmlType="submit" loading={busy} block>
            Log in
          </Button>
        </Form>
      </Card>
    </Flex>
  );
}
