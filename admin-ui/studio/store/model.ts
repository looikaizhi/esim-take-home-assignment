import { useMemo, useState } from 'react';
import { data, destinations, variation, type Plan } from '../common.js';

export const shops = {
  WEB: { name: 'eSIM Store', title: 'Website', style: 'web', brand: 'eSIM' },
  SP1: { name: 'RoamEasy MY', title: 'Shopee MY · Shop 1', style: 'shopee', brand: 'Shopee' },
  SP2: { name: 'PocketTrip MY', title: 'Shopee MY · Shop 2', style: 'shopee', brand: 'Shopee' },
  LZ1: { name: 'RoamEasy Flagship', title: 'Lazada MY', style: 'lazada', brand: 'Lazada' },
} as const;
export type Shop = keyof typeof shops;
export const shopCodes = Object.keys(shops) as Shop[];
export const places = ['TH', 'CN', 'SG', 'VN', 'HK-MO'];
export const photo = (place: string) => new URL(`./images/${place}.jpg`, import.meta.url).href;
export const categories = { all: 'All plans', daily: 'Day passes', fixed: 'Data plans' };
export const filters = { q: '', place: 'all', cat: 'all', sort: 'default', saved: false };
export const bySize = (a: Plan, b: Plan) => (a.gb ?? Infinity) - (b.gb ?? Infinity) || a.days - b.days;
export const productName = (p: Plan) => destinations[p.country] + ' eSIM ' + (p.daily ? 'Day Pass' : 'Data Plan');
// The API formats MYR to two decimal places. Sum integer sen in the cart.
export const cents = (price: string) => Number(price.replace('.', ''));
export const rm = (sen: number) => 'RM ' + (sen / 100).toFixed(2);
export type Line = { sku: string; qty: number; selected: boolean };
export type PaidLine = Line & { price: string };
export const count = (lines: Line[]) => lines.reduce((n, x) => n + x.qty, 0);
export const total = (lines: PaidLine[]) => lines.reduce((n, x) => n + x.qty * cents(x.price), 0);
export function grouped(plans: Plan[], shop: Shop) {
  const groups = new Map<string, Plan[]>();
  for (const p of plans) {
    const v = variation(p, shop);
    if (!v?.listed || !v.price) continue;
    if (!groups.has(v.listing)) groups.set(v.listing, []);
    groups.get(v.listing)!.push(p);
  }
  const order = shop === 'SP2' ? ['SG', 'VN', 'HK-MO', 'CN', 'TH'] : shop === 'LZ1' ? ['CN', 'TH', 'HK-MO', 'SG', 'VN'] : places;
  return Array.from(groups, ([key, ps]) => {
    ps.sort(bySize);
    const p = ps[0]!,
      days = ps.map((x) => x.days),
      first = Math.min(...days),
      last = Math.max(...days);
    const sizes = [...new Set(ps.map((x) => x.gb))];
    const size =
      sizes.length === 1
        ? data(p)
        : sizes.map((n) => (n === null ? 'Unlimited' : n + (sizes.includes(null) ? ' GB' : ''))).join(' / ') +
          (sizes.includes(null) ? '' : ' GB') +
          (p.daily ? '/day' : '');
    const duration = first === last ? first + (first === 1 ? ' day' : ' days') : first + '–' + last + ' days';
    const low = Math.min(...ps.map((x) => cents(variation(x, shop)!.price!)));
    return { p, ps, key, size, duration, first, low };
  }).sort(
    (a, b) =>
      (shop === 'SP2' ? -1 : 1) * (Number(b.p.daily) - Number(a.p.daily)) ||
      a.first - b.first ||
      (a.p.gb ?? Infinity) - (b.p.gb ?? Infinity) ||
      order.indexOf(a.p.country) - order.indexOf(b.p.country),
  );
}
export type Listing = ReturnType<typeof grouped>[number];
const emptyShop = () => ({ ...filters, cart: [] as Line[], likes: [] as string[], follow: false });
const blank = () => ({ WEB: emptyShop(), SP1: emptyShop(), SP2: emptyShop(), LZ1: emptyShop() });
type Invoice = { shop: Shop; request: string; lines: PaidLine[]; fromCart: boolean };
export function useShopping(plans: Plan[]) {
  const [shop, switchShop] = useState<Shop>('WEB');
  const [stores, set] = useState(blank);
  const [invoice, review] = useState<Invoice>();
  const [qty, quantity] = useState(1);
  const [placed, receipt] = useState('');
  const listings = useMemo(() => grouped(plans, shop), [plans, shop]);
  const products = useMemo(() => new Map(plans.map((p) => [variation(p, shop)?.sku, p])), [plans, shop]);
  function update(part: Partial<ReturnType<typeof emptyShop>>) {
    if (part.cart) review(undefined);
    set((prev) => ({ ...prev, [shop]: { ...prev[shop], ...part } }));
  }
  function reset() {
    set(blank());
    review(undefined);
    quantity(1);
    switchShop('WEB');
    receipt('');
  }
  return {
    shop,
    store: shops[shop],
    web: shop === 'WEB',
    lz: shop === 'LZ1',
    st: stores[shop],
    listings,
    products,
    update,
    switchShop,
    qty,
    quantity,
    invoice,
    review,
    placed,
    receipt,
    reset,
  };
}
