import { createRoot } from 'react-dom/client';
import { Theme } from '../ui.js';
import { OrderPage } from './order-page.js';

createRoot(document.getElementById('root')!).render(
  <Theme>
    <OrderPage />
  </Theme>,
);
