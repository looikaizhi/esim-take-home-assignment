import { ArrowRight, X } from 'lucide-react';
import { useStudio, type Studio } from './common.js';

export const scenarios = {
  purchase: ['Complete an order', 'Buy three eSIMs and verify delivery.'],
  duplicate: ['Duplicate webhooks', 'Send five callbacks for three eSIMs.'],
  refund: ['Partial refund', 'Use one card, approve a refund and record a credit.'],
  failure: ['Failed purchase', 'Recover one failed unit without reissuing the others.'],
  settlement: ['Marketplace settlement', 'Compare the estimated fee with the final fee.'],
  full: ['Full demo', 'Check delivery, usage and refunds on one order.'],
} as const;
export type Scenario = keyof typeof scenarios;
export type Tour = { scenario: Scenario; order?: string };
export const demoSku = 'WEB-CN-DAY-1GB-03D';
export const demoShop = (scenario: Scenario) => (scenario === 'settlement' ? 'SP1' : 'WEB');
export const rulesFor = (scenario: Scenario) =>
  scenario === 'duplicate' || scenario === 'full'
    ? ['notify-three-times' as const]
    : scenario === 'failure'
      ? ['low-balance' as const]
      : [];

interface Step {
  hint: string;
  label?: string;
  action?: () => void;
  form?: string;
}
function nextStep({ scenario: s, order: id }: Tour, ctx: Studio, resume: () => void, finish: () => void): Step {
  const { page, detail: o, state, run, inspect, locate, shopping, order, showDialog } = ctx;
  if (!id) {
    if (page === 'checkout' && shopping.invoice?.shop === shopping.shop)
      return { hint: 'Confirm the order. No real payment is taken.', label: 'Place order', form: 'place-order' };
    if (page === 'product' && shopping.listings.some((l) => l.ps.includes(ctx.plan)))
      return { hint: 'Review the selected plan and quantity.', label: 'Buy now', form: 'buy-plan' };
    return { hint: 'Continue with the selected plan.', label: 'View product', action: resume };
  }
  const admin = { hint: 'Inspect deliveries, purchase calls and costs.', label: 'View order', action: () => inspect(id) };
  if (!o || o.id !== id) return order !== id ? admin : { hint: 'Loading order…' };
  const here = ctx.inspecting && order === id;
  const u = o.cards[0];
  if (!u) return { hint: 'Check the missing items in Admin.', label: 'Orders', action: () => ctx.go('orders') };
  const failed = o.cards.find((c) => c.status === 'FAILED' && !c.refund);
  if (failed)
    return !here
      ? admin
      : {
          hint: 'Retry only the failed unit.',
          label: 'Retry purchase',
          action: () => void run({ type: 'card', action: 'retry', id: failed.id }),
        };
  if (o.cards.some((c) => !c.delivery && !c.refund)) return !here ? admin : { hint: 'Review pending purchases below.' };
  if ((s === 'duplicate' || s === 'full') && o.submissions === 1)
    return !here
      ? admin
      : {
          hint: 'Check callback counts, then replay the same order.',
          label: 'Replay order',
          action: () => void run({ type: 'replay', order: id }),
        };
  if (s === 'refund' || s === 'full') {
    if (!u.refund) {
      const card = state.cards.find((c) => c.iccid === u.iccid);
      if (!card) return { hint: 'Card unavailable in this run.', label: 'Finish', action: finish };
      if (card.status === 'NOTACTIVE' || (card.status === 'INUSE' && !card.used)) {
        if (page !== 'sim' || ctx.filter !== card.iccid)
          return { hint: 'Find the first issued eSIM.', label: 'Open Provider', action: () => locate(card.iccid) };
        const phone = (action: 'install' | 'connect' | 'usage') => () =>
          void run({ type: 'phone', action, iccid: card.iccid, ...(action === 'usage' ? { gb: 0.4 } : {}) });
        if (!card.installed) return { hint: 'Install the first profile.', label: 'Install', action: phone('install') };
        if (card.status === 'NOTACTIVE')
          return { hint: 'Connect the eSIM to the network.', label: 'Activate', action: phone('connect') };
        return { hint: 'Simulate mobile data usage.', label: 'Use 0.4 GB', action: phone('usage') };
      }
      if (page !== 'buyer' || order !== id || shopping.shop !== o.shop)
        return {
          hint: 'Return to the buyer’s receipt.',
          label: 'Open Storefront',
          action: () => {
            shopping.switchShop(o.shop);
            ctx.select(id);
            ctx.go('buyer');
          },
        };
      return { hint: 'Request a refund for card 1.', label: 'Request refund', action: () => showDialog('ask', u) };
    }
    if (!here) return admin;
    if (u.refund.status === 'REQUESTED')
      return { hint: 'Review usage and enter RM 8.00.', label: 'Review refund', action: () => showDialog('review', u) };
    if (u.refund.status === 'APPROVED' && u.refund.credit == null)
      return { hint: 'Enter the provider credit of USD 1.00.', label: 'Record credit', action: () => showDialog('credit', u) };
  }
  if (!here) return admin;
  if (s === 'settlement' && !o.settled && o.shop !== 'WEB')
    return {
      hint: 'Replace the estimated payout with the platform settlement.',
      label: 'Enter final fee',
      action: () => showDialog('settle', u),
    };
  return { hint: 'Check the delivery counts and order profit below.', label: 'Finish', action: finish };
}
export function Walkthrough({ tour, resume, end }: { tour: Tour; resume: () => void; end: (finish: boolean) => void }) {
  const ctx = useStudio();
  const { label, action, form, hint } = nextStep(tour, ctx, resume, () => end(true));
  return (
    <div className="walk">
      <div className="row">
        <b>{scenarios[tour.scenario][0]}</b>
        <span className="grow">{hint}</span>
        {label && (
          <button className="row" type={form ? 'submit' : 'button'} form={form} onClick={action}>
            {label}
            <ArrowRight size={14} />
          </button>
        )}
        <button className="icon" aria-label="Exit walkthrough" onClick={() => end(false)}>
          <X size={16} />
        </button>
      </div>
    </div>
  );
}
