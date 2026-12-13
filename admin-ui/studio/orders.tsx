import { OrderDrawer } from '../src/orders-page.js';
import { QRCode } from 'antd';
import { shops, cents, rm } from './store/model.js';
import { ArrowRight, ArrowLeft, MessageCircle, QrCode, ArrowUpRight, CircleCheck, Repeat2, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Detail, Unit } from '../../demo/studio/controller.js';
import type { OrderPage, ShownCard } from '../../src/channels/website/order-page-api.js';
import type { ReviewedCard } from '../../src/refunds/refunds.js';
import { get } from '../src/client.js';
import {
  CopyText,
  Country,
  Field,
  MoneyInput,
  Panel,
  Tag,
  short,
  useStudio,
  label as planLabel,
  destinations,
  type Plan,
} from './common.js';
import { Traces } from './provider.js';

type Dialog = 'settle' | 'receipts' | 'audit' | 'ask' | 'review' | 'credit';
export function Details({ dialog, close, u, o, p }: { dialog: Dialog; close: () => void; u: Unit; o: Detail; p?: Plan }) {
  const { run } = useStudio(),
    [amount, set] = useState(''),
    [review, load] = useState<ReviewedCard>(),
    [error, fail] = useState('');
  useEffect(() => {
    if (dialog === 'review' && u.refund)
      void get<ReviewedCard[]>('refunds/' + u.refund.id + '/usage')
        .then((rows) => load(rows.find((c) => c.cardId === u.id)))
        .catch((e) => fail(e.message));
  }, [dialog, u.id, u.refund?.id]);
  if (dialog === 'receipts' || dialog === 'audit') {
    const audit = dialog === 'audit',
      events = o.receipts.filter((e) => !audit || u.keys.includes(e.key));
    return (
      <Panel wide title={audit ? 'Card ' + u.seq + ' activity' : 'Webhook receipts'} close={close}>
        <div>
          <h3>
            {shops[o.shop].title} order {short(o.id)}
          </h3>
          <p>{events.length} delivery attempts · Newest first</p>
        </div>
        {audit && (
          <dl>
            <Field name="Seller SKU">{u.sku}</Field>
            {u.attempt && (
              <>
                <Field name="Channel order">
                  <CopyText text={u.attempt.channel} />
                </Field>
                <Field name="Idempotency key">
                  <CopyText text={u.attempt.key} />
                </Field>
              </>
            )}
            {u.iccid && (
              <Field name="ICCID">
                <CopyText text={u.iccid} />
              </Field>
            )}
            <Field name="Delivered">{u.delivery ?? 'Pending'}</Field>
          </dl>
        )}
        {events.length ? <Traces events={events} /> : <p>No webhooks received for this selection.</p>}
        <small>
          Processed indicates the receiver handled that event. Check the order totals to see whether a new delivery or cost resulted.
        </small>
      </Panel>
    );
  }
  if (dialog === 'settle') return <Settlement o={o} close={close} />;
  const credit = dialog === 'credit',
    ask = dialog === 'ask';
  return (
    <Panel title={credit ? 'Record provider credit' : ask ? 'Request a refund?' : 'Review refund'} close={close}>
      {p ? <Country p={p} /> : <b>{u.sku}</b>}
      <div>
        Card {u.seq} · RM {u.unit}
      </div>
      {u.iccid && <CopyText text={u.iccid} />}
      {ask ? (
        <>
          <p>This code will be hidden during review. You can withdraw your request until it is decided.</p>
          <button
            className="btn primary"
            onClick={async () => {
              if (await run({ type: 'card', id: u.id, action: 'request' })) close();
            }}
          >
            Confirm request
          </button>
        </>
      ) : error ? (
        <p role="alert">{error}</p>
      ) : !credit && !review ? (
        <p>Checking with the provider…</p>
      ) : (
        <form
          className="stack"
          onSubmit={async (e) => {
            e.preventDefault();
            const ok = credit
              ? await run({ type: 'credit', id: u.id, amount })
              : await run({ type: 'approve', id: u.id, refund: u.refund!.id, seen: review!.usage, amount: amount || undefined });
            if (ok) close();
          }}
        >
          {credit ? (
            <p>Enter the credit agreed with the provider outside the system. Enter zero if no amount was returned.</p>
          ) : (
            <p>
              {o.shop !== 'WEB' && 'Simulate a decision in ' + shops[o.shop].brand + ' Seller Center. '}Usage · {review!.usage}.
              Approval permanently hides this code. A card in use will be submitted for termination.
            </p>
          )}
          {credit || !review?.defaultMyr ? (
            <MoneyInput
              title={credit ? 'Credit received (USD)' : 'Buyer refund (MYR)'}
              value={amount}
              max={Number(credit ? (p?.usd ?? Infinity) : u.unit)}
              change={set}
            />
          ) : (
            <b>Full refund · RM {review.defaultMyr}</b>
          )}
          <div className="row">
            {!credit && (
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  if (await run({ type: 'card', action: 'reject', id: u.id })) close();
                }}
              >
                Decline
              </button>
            )}
            <button className="btn primary end">{credit ? 'Record credit' : 'Approve'}</button>
          </div>
        </form>
      )}
    </Panel>
  );
}

function Settlement({ o, close }: { o: Detail; close: () => void }) {
  const { run } = useStudio();
  const estimate = o.profit?.estimates.find((e) => e.cardId === null)?.amountMyr ?? o.kept;
  const [amount, set] = useState((Math.max(0, cents(o.kept) - cents(estimate) - 50) / 100).toFixed(2));
  return (
    <Panel title="Confirm marketplace fee" close={close}>
      <p>
        {short(o.id)} · {shops[o.shop].title}
      </p>
      <dl>
        <Field name="After refunds">RM {o.kept}</Field>
        <Field name="Estimated payout">RM {estimate}</Field>
      </dl>
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await run({ type: 'settle', order: o.id, fee: amount })) close();
        }}
      >
        <MoneyInput title="Final fee (MYR)" value={amount} change={set} max={Number(o.kept)} />
        <p className="note">The local marketplace will publish this payout. Admin will read the settlement and update profit.</p>
        <button className="btn primary">Confirm settlement</button>
      </form>
    </Panel>
  );
}

type Code = Pick<ShownCard, 'id' | 'status'> & { lpa?: string | null };
function CardRow({ u, buyer, shown, show }: { u: Unit; buyer: boolean; shown?: Code; show: (dialog: Dialog) => void }) {
  const { run, locate, plans } = useStudio();
  const plan = plans.find((p) => p.variations.some((v) => v.sku === u.sku));
  const pending = u.refund?.status === 'REQUESTED',
    approved = u.refund?.status === 'APPROVED',
    failed = u.status === 'FAILED';
  const ready = shown?.status === 'ready' && shown.lpa;
  const action = (name: string, dialog: Dialog) => (
    <button className="btn sm green" onClick={() => show(dialog)}>
      {name}
    </button>
  );
  const label = approved
    ? 'Refunded'
    : pending
      ? 'Refund pending'
      : failed
        ? 'Failed'
        : u.service === 'INUSE'
          ? 'In use'
          : u.service === 'USED'
            ? 'Used'
            : u.profile === 'Enabled'
              ? 'Installed'
              : u.delivery
                ? 'Issued'
                : 'Preparing';
  return (
    <div className="unit row">
      {buyer && ready && <QRCode value={ready} size={92} bordered={false} />}
      <div className="grow">
        <div className="row wrap">
          <h3>Card {u.seq}</h3>
          <Tag color={approved ? '' : pending ? 'warn' : failed ? 'bad' : u.service === 'INUSE' ? 'green' : 'blue'}>{label}</Tag>
        </div>
        {u.iccid && (
          <div className="row wrap top">
            <CopyText text={u.iccid} />
            {!buyer && (
              <button className="link" onClick={() => locate(u.iccid!)}>
                Provider <ArrowUpRight size={13} />
              </button>
            )}
          </div>
        )}
        <span className="sub">{plan ? destinations[plan.country] + ' · ' + planLabel(plan) : u.sku}</span>
        <span className="sub">
          {pending
            ? 'Code hidden during review'
            : approved
              ? 'Refunded RM ' + u.refund?.amount
              : failed
                ? buyer
                  ? 'The shop is checking your order.'
                  : 'Purchase failed · ' + (u.attempt?.error ?? 'Unknown')
                : u.delivery
                  ? buyer
                    ? 'Demo QR · Test only'
                    : 'Delivered'
                  : 'Waiting for issue'}
        </span>
        {!buyer && approved && (
          <span className="sub">
            {u.refund?.credit ? 'Credit USD ' + u.refund.credit : 'Provider credit pending'}
            {u.service === 'TERMINATION' ? ' · Service ended' : ''}
          </span>
        )}
        {!buyer && u.terminationError && <p className="warning">{u.terminationError} · Manual follow-up needed</p>}
      </div>
      <div>
        {buyer ? (
          pending ? (
            <button className="btn sm" onClick={() => void run({ type: 'card', action: 'withdraw', id: u.id })}>
              Withdraw request
            </button>
          ) : (
            !approved && action('Request refund', 'ask')
          )
        ) : pending ? (
          action('Review refund', 'review')
        ) : approved && !u.refund?.credit && u.iccid ? (
          action('Record credit', 'credit')
        ) : failed ? (
          <button className="btn sm" onClick={() => void run({ type: 'card', action: 'retry', id: u.id })}>
            Retry purchase
          </button>
        ) : !u.delivery && !approved && u.attempt?.due ? (
          <button className="btn sm" onClick={() => void run({ type: 'card', action: 'advance', id: u.id })}>
            Run scheduled step
          </button>
        ) : (
          action('View activity', 'audit')
        )}
      </div>
    </div>
  );
}
function Profit({ o }: { o: Detail }) {
  const { showDialog, refresh, go } = useStudio();
  const [ledger, showLedger] = useState(false);
  const profit = o.profit;
  if (!profit) return null;
  const sums = new Map<string, number>();
  for (const line of [...profit.entries.filter((e) => e.counted), ...profit.estimates]) {
    if (line.amountMyr !== null) sums.set(line.label, (sums.get(line.label) ?? 0) + Math.round(Number(line.amountMyr) * 100));
  }
  return (
    <section className="surface padded stack">
      <h2>Order profit</h2>
      <dl>
        {[...sums].map(([name, cents]) => (
          <Field key={name} name={name}>
            {cents < 0 ? '− ' : ''}RM {(Math.abs(cents) / 100).toFixed(2)}
          </Field>
        ))}
      </dl>
      <div className="spread">
        <h3>{profit.estimated ? 'Estimated profit' : 'Profit'}</h3>
        <h2>RM {profit.profitMyr}</h2>
      </div>
      <p className="small">
        {shops[o.shop].title} · Credits use the original purchase exchange rate. Enter the amount returned by the provider separately.
      </p>
      {o.shop !== 'WEB' && !o.settled && o.cards[0] && o.cards.every((u) => u.delivery) && (
        <button className="btn" onClick={() => showDialog('settle', o.cards[0]!)}>
          Enter final fee
        </button>
      )}
      <div className="spread">
        <button className="link" onClick={() => showLedger(true)}>
          View ledger <ArrowRight size={14} />
        </button>
        <button className="link" onClick={() => go('report')}>
          View report <ArrowRight size={14} />
        </button>
      </div>
      {ledger && <OrderDrawer id={o.internal} close={() => showLedger(false)} onChanged={refresh} />}
    </section>
  );
}

export function Orders() {
  const { detail: o, plans, page, order, revision, go, run, shopping } = useStudio(),
    buyer = page === 'buyer';
  const [view, set] = useState<Code[]>(),
    [error, fail] = useState('');
  const [panel, open] = useState<{ dialog: Dialog; unit: Unit }>();
  useEffect(() => {
    let valid = true;
    fail('');
    set(undefined);
    open(undefined);
    if (!buyer || !o || o.id !== order) return;
    const detail = o;
    async function load() {
      let data: Code[] | undefined;
      if (buyer && !detail.page) data = await get<Code[]>('studio/orders/' + order + '/chat');
      else if (buyer) {
        const res = await fetch(detail.page, { headers: { accept: 'application/json' }, cache: 'no-store' });
        if (!res.ok) throw Error('Buyer order is unavailable.');
        data = ((await res.json()) as OrderPage).cards;
      }
      if (valid) set(data);
    }
    void load().catch((e) => {
      if (valid) fail(e.message);
    });
    return () => {
      valid = false;
    };
  }, [order, revision, buyer, o]);
  if (!order)
    return (
      <section className="surface empty">
        <h2>No orders in this run</h2>
        <button className="btn green" onClick={() => go('shop')}>
          Open Storefront
        </button>
      </section>
    );
  if (error) return <p role="alert">{error}</p>;

  if (!o || o.id !== order || (buyer && !view)) return <p>Loading order…</p>;
  const forSku = (sku: string) => plans.find((p) => p.variations.some((v) => v.sku === sku));
  const store = shops[o.shop],
    web = o.shop === 'WEB';
  const n = o.cards.length,
    issued = o.cards.filter((u) => u.iccid).length,
    delivered = o.cards.filter((u) => u.delivery).length,
    returned = o.cards.filter((u) => u.refund?.status === 'APPROVED').length,
    pending = o.cards.filter((u) => u.refund?.status === 'REQUESTED').length;
  const ok = issued === n && delivered === n && o.costs === n;
  const available = view?.filter((c) => c.status === 'ready').length;
  return (
    <>
      {buyer ? (
        <div className="cart-top">
          <button className="link" onClick={() => go('history')}>
            <ArrowLeft size={16} />
            {web ? 'My eSIMs' : 'My Purchases'}
          </button>
          <h1>{shopping.placed === order ? 'Order placed' : 'Order details'}</h1>
        </div>
      ) : (
        <div className="title spread wrap">
          <div>
            <button className="row hubback" onClick={() => go('orders')}>
              <ArrowLeft size={14} />
              All orders
            </button>
            <h1>Order details</h1>
          </div>
          <div className="row wrap">
            <button className="btn" onClick={() => void run({ type: 'replay', order })}>
              <Repeat2 size={16} />
              Replay order
            </button>
          </div>
        </div>
      )}
      <div className={buyer ? 'checkout-layout' : 'cols detail'}>
        <div className="stack">
          <section className={buyer ? 'order-box' : 'surface padded'}>
            <div className="spread wrap">
              <h2>Order {short(order)}</h2>
              <Tag color={pending || !ok ? 'warn' : returned ? 'violet' : 'green'}>
                {buyer
                  ? available + ' of ' + n + ' available'
                  : pending
                    ? pending + ' awaiting review'
                    : !ok
                      ? 'Action needed'
                      : returned === n
                        ? 'Refunded'
                        : returned
                          ? 'Partially refunded'
                          : 'Fulfilled'}
              </Tag>
            </div>
            {o.items.map((line) => {
              const p = forSku(line.sku);
              return (
                <div key={line.sku} className="spread wrap top">
                  {p ? <Country p={p} /> : line.sku}
                  <div className="right">
                    <b>{rm(cents(line.unitPriceMyr) * line.quantity)}</b>
                    <span className="sub">
                      {line.quantity} × RM {line.unitPriceMyr} · {line.sku}
                    </span>
                  </div>
                </div>
              );
            })}
            {!buyer && (
              <div className="sub top">
                {store.title} · RM {o.amount} · {o.submissions} order submission{o.submissions === 1 ? '' : 's'}
              </div>
            )}
          </section>
          {!buyer && (
            <section className="surface padded">
              <div className="spread wrap">
                <h2>Fulfilment checks</h2>
                <button className="link" onClick={() => open({ dialog: 'receipts', unit: o.cards[0]! })}>
                  View receipts →
                </button>
              </div>
              <div className="checks">
                {[
                  ['Create calls', o.calls],
                  ['Issuance callbacks', o.receipts.filter((e) => e.eventType === 1).length],
                  ['eSIMs issued', issued],
                  ['Delivered units', delivered],
                  ['Cost entries', o.costs],
                ].map(([t, v]) => (
                  <div key={t}>
                    <b>{v}</b>
                    <span>{t}</span>
                  </div>
                ))}
              </div>
              <div className={'row verdict ' + (!ok ? 'warn' : '')}>
                {ok ? (
                  <>
                    <CircleCheck size={17} />
                    All units delivered. One recorded cost per unit.
                  </>
                ) : (
                  <>
                    <TriangleAlert size={17} />
                    Check the purchase history below.
                  </>
                )}
              </div>
            </section>
          )}
          <div className={buyer ? 'order-box delivered' : 'surface units'}>
            {buyer && (
              <>
                <h2 className="row">
                  {web ? <QrCode size={20} /> : <MessageCircle size={20} />}
                  {web ? 'Your eSIMs' : store.brand + ' chat'}
                </h2>
                {!web && (
                  <p className="msg">
                    {store.name} · Delivery for order {short(o.id)}.
                  </p>
                )}
              </>
            )}
            {o.cards.map((u) => (
              <CardRow
                key={u.id}
                u={u}
                buyer={buyer}
                shown={view?.find((c) => c.id === u.id)}
                show={(dialog) => open({ dialog, unit: u })}
              />
            ))}
          </div>
        </div>
        <aside className="stack">
          {buyer ? (
            <section className="order-box bill">
              <h2>{store.name}</h2>
              <dl>
                <Field name="Order total">RM {o.amount}</Field>
                <Field name="Items">{n}</Field>
                <Field name="Delivery">{web ? 'My eSIMs' : store.brand + ' chat'}</Field>
              </dl>
              <p>All codes are for testing. No payment was taken.</p>
              {web && (
                <a className="link top" href={o.page} target="_blank" rel="noreferrer">
                  Open buyer order page ↗
                </a>
              )}
              <button className="pay-now" onClick={() => go('shop')}>
                Continue shopping
              </button>
            </section>
          ) : (
            <>
              <Profit o={o} />
              <section className="surface padded">
                <h3>Purchase history</h3>
                {o.cards.map((u) => (
                  <button key={u.id} className="row hist pick" onClick={() => open({ dialog: 'audit', unit: u })}>
                    <span className="grow">
                      Card {u.seq} · {u.attempt?.status}
                      <span className="sub">
                        Attempt {u.attempt?.number} · {u.attempt?.channel}
                      </span>
                    </span>
                    ›
                  </button>
                ))}
              </section>
            </>
          )}
        </aside>
      </div>
      {panel && <Details dialog={panel.dialog} u={panel.unit} o={o} p={forSku(panel.unit.sku)} close={() => open(undefined)} />}
    </>
  );
}
