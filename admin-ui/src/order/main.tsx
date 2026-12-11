import { App, ConfigProvider } from 'antd';
import { createRoot } from 'react-dom/client';
import { OrderPage } from './order-page.js';

createRoot(document.getElementById('root')!).render(
  <ConfigProvider theme={{ token: { colorPrimary: '#0f766e', colorLink: '#0f766e', borderRadius: 8 } }}>
    <App>
      <OrderPage />
    </App>
  </ConfigProvider>,
);
