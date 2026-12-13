import type { useShopping } from './store/model.js';
import { createContext, useContext, useRef, useEffect, useId, useState, type ReactNode } from 'react';
import { ChevronDown, Copy, Check, X } from 'lucide-react';
import type { State, Plan, Action, Detail, Unit } from '../../demo/studio/controller.js';

export type { State, Plan, Action };
export type Card = State['cards'][number];
export type Page =
  | 'hub'
  | 'todo'
  | 'refunds'
  | 'report'
  | 'sim'
  | 'events'
  | 'shop'
  | 'product'
  | 'cart'
  | 'checkout'
  | 'history'
  | 'buyer'
  | 'orders'
  | 'listings';
export interface Studio {
  state: State;
  shopping: ReturnType<typeof useShopping>;
  plans: Plan[];
  plan: Plan;
  choose: (p: Plan) => void;
  order: string;
  select: (id: string) => void;
  locate: (iccid: string) => void;
  filter: string;
  search: (value: string) => void;
  run: (action: Action) => Promise<boolean>;
  go: (page: Page) => void;
  page: Page;
  inspecting: boolean;
  revision: number;
  detail?: Detail;
  refresh: () => Promise<void>;
  inspect: (id: string) => void;
  showDialog: (dialog: 'ask' | 'review' | 'credit' | 'settle', unit: Unit) => void;
}
export const Context = createContext<Studio | null>(null);
export const useStudio = () => useContext(Context)!;
export const destinations: Record<string, string> = {
  CN: 'China',
  TH: 'Thailand',
  SG: 'Singapore',
  VN: 'Vietnam',
  'HK-MO': 'Hong Kong & Macau',
};
export const data = (p: Plan) => (p.gb === null ? 'Unlimited' : p.gb + ' GB' + (p.daily ? '/day' : ''));
export const label = (p: Plan) => data(p) + ' · ' + p.days + (p.days === 1 ? ' day' : ' days');
export const variation = (p: Plan, shop = 'WEB') => p.variations.find((v) => v.shop === shop);
export const short = (id: string) => id.slice(0, 9);
export const time = (at: string) => new Date(at).toLocaleTimeString('en-GB');
export function Flag({ place }: { place: string }) {
  return (
    <span className={'flag ' + (place.includes('-') ? 'double' : '')}>
      {place.split('-').map((s) => (
        <img alt="" key={s} src={new URL(`./flags/${s.toLowerCase()}.svg`, import.meta.url).href} />
      ))}
    </span>
  );
}
export function Country({ p }: { p: Plan }) {
  return (
    <div className="country">
      <Flag place={p.country} />
      <div>
        <b>{destinations[p.country]}</b>
        <span className="sub">{label(p)}</span>
      </div>
    </div>
  );
}
export function Tag({ children, color = '' }: { children: ReactNode; color?: string }) {
  return <span className={'tag ' + color}>{children}</span>;
}
export function Choice({
  title,
  value,
  items,
  onPick,
}: {
  title: string;
  value: string;
  items: Record<string, string>;
  onPick: (v: string) => void;
}) {
  return (
    <label className="select">
      <select aria-label={title} value={value} onChange={(e) => onPick(e.target.value)}>
        {Object.entries(items).map(([key, name]) => (
          <option key={key} value={key}>
            {name}
          </option>
        ))}
      </select>
      <ChevronDown size={15} />
    </label>
  );
}
export function Field({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}
export function CopyText({ text }: { text: string }) {
  const [ok, set] = useState(false);
  return (
    <button
      className="copy"
      title={'Copy ' + text}
      onClick={async (e) => {
        const el = e.currentTarget.firstElementChild!;
        try {
          await navigator.clipboard.writeText(text);
          set(true);
          setTimeout(() => set(false), 1500);
        } catch {
          const r = document.createRange();
          r.selectNodeContents(el);
          window.getSelection()?.removeAllRanges();
          window.getSelection()?.addRange(r);
        }
      }}
    >
      <span className="id">{text}</span>
      {ok ? <Check size={14} /> : <Copy size={14} />}
    </button>
  );
}
export function Panel({
  title,
  close,
  children,
  foot,
  wide = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  foot?: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null),
    id = useId();
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      className={wide ? 'side' : 'modal'}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="dialog-title spread">
        <h2 id={id}>{title}</h2>
        <button className="icon" aria-label="Close" onClick={close}>
          <X size={18} />
        </button>
      </div>
      <div className="body stack">{children}</div>
      {foot && <div className="foot row">{foot}</div>}
    </dialog>
  );
}
export function MoneyInput({ title, max, value, change }: { title: string; max: number; value: string; change: (v: string) => void }) {
  return (
    <label className="spread">
      {title}
      <input type="number" required step=".01" min="0" max={max} value={value} onChange={(e) => change(e.target.value)} />
    </label>
  );
}
