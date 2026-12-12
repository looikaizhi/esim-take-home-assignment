import { useStudio } from '../common.js';
import { Orders } from '../orders.js';
import { Header } from './header.js';
import { Browse } from './browse.js';
import { Product } from './product.js';
import { Cart, History } from './cart.js';

export function Storefront() {
  const {
    page,
    plan,
    order,
    state,
    shopping: { shop, store, listings, invoice },
  } = useStudio();
  const listing = listings.find((l) => l.ps.includes(plan));
  const mine = state.orders.some((o) => o.id === order && o.shop === shop);
  return (
    <div className={'shopping ' + store.style}>
      <Header key={page} />
      <main key={shop}>
        {page === 'buyer' && mine ? (
          <Orders key={order} />
        ) : page === 'history' || page === 'buyer' ? (
          <History />
        ) : page === 'cart' || page === 'checkout' ? (
          <Cart checkout={page === 'checkout' && invoice?.shop === shop} />
        ) : page === 'product' && listing ? (
          <Product key={listing.key} listing={listing} />
        ) : (
          <Browse />
        )}
      </main>
    </div>
  );
}
