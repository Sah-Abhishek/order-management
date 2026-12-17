import Link from 'next/link';
import {
  Check,
  ChevronsRight,
  CircleCheck,
  Clock,
  Eye,
  Link2,
  MapPin,
  Monitor,
  Pencil,
  Phone,
  RotateCcw,
  X,
} from 'lucide-react';

import { connectionStatus } from '../src/auth-flow';
import { getRepo } from '../src/db/index';
import type { OrderRow } from '../src/db/orders-repo';
import { today } from '../src/dates';

import { recordCallAction } from './actions';
import { ConsoleKeys } from './_components/console-keys';
import { TopBar } from './_components/top-bar';
import {
  Key,
  Stat,
  clock,
  confirmationLabel,
  money,
  plainMoney,
  spacedPhone,
} from './_components/ui';

export const dynamic = 'force-dynamic';

type Raw = Record<string, unknown>;

function raw(order: OrderRow): Raw {
  try {
    const parsed: unknown = JSON.parse(order.raw_json);
    return parsed && typeof parsed === 'object' ? (parsed as Raw) : {};
  } catch {
    return {};
  }
}

function str(value: unknown): string | null {
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  if (typeof value === 'number') return String(value);
  return null;
}

/** The lines a seller reads back down the phone, in the order they say them. */
function addressLines(order: OrderRow): string[] {
  const r = raw(order);
  const street = [str(r['address_house']), str(r['address_line'])].filter(Boolean).join(', ');
  const place = [order.city, order.state].filter(Boolean).join(', ');
  const withPin = [place, str(r['pincode'])].filter(Boolean).join(' ');
  return [order.customer_name ?? 'Customer', street, withPin].filter((line) => line !== '');
}

function itemSummary(order: OrderRow): string {
  const r = raw(order);
  const products = r['products'];
  if (Array.isArray(products) && products.length > 0) {
    const names = products.map((p) => (typeof p === 'string' ? p : str((p as Raw)['name']))).filter(Boolean);
    if (names.length > 0) return names.join(', ');
  }
  const single = str(products) ?? str(r['items']);
  return single ?? `${order.item_count ?? 1} item`;
}

export default async function ConsolePage({
  searchParams,
}: {
  searchParams: Promise<{ at?: string }>;
}) {
  const { at } = await searchParams;
  const repo = getRepo();
  const status = connectionStatus();
  const date = today();

  const all = repo.listOrders({ date }, 500);
  const lastRun = repo.lastSuccessfulSyncRun();
  const serverLabel = status.serverUrl ? new URL(status.serverUrl).host : 'ShopDeck, read only';
  const lastSync = lastRun ? clock(lastRun.finished_at ?? lastRun.started_at) : null;

  // oldest first: the person who has waited longest gets called next
  const queue = all
    .filter((order) => order.confirmation_status === 'pending')
    .sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''));

  const called = all.length - queue.length;
  const unconfirmedValue = queue.reduce((sum, order) => sum + (order.total_amount ?? 0), 0);

  // ── nothing to work with yet ─────────────────────────────────────────
  if (all.length === 0) {
    return (
      <div className="app">
        <ConnectScreen connected={status.connected} problem={status.problem} />
      </div>
    );
  }

  const chrome = (
    <TopBar
      active="queue"
      called={called}
      total={all.length}
      connected={status.connected}
      serverLabel={serverLabel}
      lastSync={lastSync}
    />
  );

  const recent = all
    .filter((order) => order.call_attempts > 0)
    .sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''))
    .slice(0, 3);

  const dayRail = (
    <aside className="dayrail">
      <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-2)' }}>Today</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <Stat label="Orders placed" value={all.length} />
        <Stat label="Called" value={called} />
        <Stat
          label="Confirmed"
          value={all.filter((o) => o.confirmation_status === 'confirmed').length}
        />
        <Stat
          label="Refused"
          value={all.filter((o) => o.confirmation_status === 'cancelled').length}
        />
        <Stat
          label="Call back"
          value={all.filter((o) => o.call_outcome === 'call_back_later' && o.confirmation_status === 'pending').length}
        />
        <Stat label="Not yet called" value={queue.length} />
      </div>
      <hr className="rule" />
      <div>
        <div className="risk-label">Cash on delivery, not yet confirmed</div>
        <div className="risk-value mono">{money(unconfirmedValue)}</div>
      </div>
      <hr className="rule" />
      <div className="meta mono">
        {lastSync ? <span>Synced {lastSync}</span> : <span>Not synced yet</span>}
        <span>{serverLabel}</span>
        <span>read only</span>
      </div>
    </aside>
  );

  // ── the day is done ──────────────────────────────────────────────────
  if (queue.length === 0) {
    const confirmed = all.filter((o) => o.confirmation_status === 'confirmed');
    const refused = all.filter((o) => o.confirmation_status === 'cancelled');
    const callBacks = all.filter((o) => o.call_outcome === 'call_back_later');
    return (
      <div className="app">
        {chrome}
        <div className="body">
          <nav className="rail">
            <div className="rail-head">
              Waiting to be called <span>0</span>
            </div>
            <p className="empty">Nothing waiting. New orders drop in here as they are placed.</p>
          </nav>
          <main className="main" style={{ justifyContent: 'center' }}>
            <div className="card">
              <h1 style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 30 }}>
                <CircleCheck size={28} className="t-positive" aria-hidden="true" />
                Every order is called.
              </h1>
              <p style={{ color: 'var(--text-2)', marginTop: 8 }}>
                {all.length} orders, nothing left waiting on a call.
              </p>
              <div className="cleared-figs" style={{ margin: '24px 0' }}>
                <div>
                  <div className="fact-label">Confirmed</div>
                  <div className="cleared-value mono t-positive">{confirmed.length}</div>
                </div>
                <div>
                  <div className="fact-label">Refused</div>
                  <div className="cleared-value mono t-negative">{refused.length}</div>
                </div>
                <div>
                  <div className="fact-label">Call back tomorrow</div>
                  <div className="cleared-value mono t-waiting">{callBacks.length}</div>
                </div>
                <div>
                  <div className="fact-label">Value confirmed</div>
                  <div className="cleared-value mono">
                    {money(confirmed.reduce((s, o) => s + (o.total_amount ?? 0), 0))}
                  </div>
                </div>
              </div>
              <hr className="rule" />
              <p className="thesis" style={{ marginTop: 20 }}>
                Every refusal is logged here only. Nothing was written back to ShopDeck.
              </p>
            </div>
          </main>
          {dayRail}
        </div>
      </div>
    );
  }

  // ── the call in hand ─────────────────────────────────────────────────
  const current = queue.find((order) => order.order_id === at) ?? queue[0]!;
  const index = queue.indexOf(current);
  const next = queue[index + 1] ?? queue[0]!;
  const previous = queue[index - 1] ?? queue[queue.length - 1]!;
  const phone = spacedPhone(current.customer_phone);
  const r = raw(current);

  return (
    <div className="app">
      {chrome}
      <ConsoleKeys
        telHref={current.customer_phone ? `tel:${current.customer_phone}` : null}
        nextHref={`/?at=${encodeURIComponent(next.order_id)}`}
        previousHref={`/?at=${encodeURIComponent(previous.order_id)}`}
        detailHref={`/orders/${encodeURIComponent(current.order_id)}`}
      />
      <div className="body">
        <nav className="rail">
          <div className="rail-head">
            Waiting to be called <span className="mono">{queue.length}</span>
          </div>
          {queue.slice(0, 12).map((order) => {
            const label = confirmationLabel(order);
            return (
              <Link
                key={order.order_id}
                href={`/?at=${encodeURIComponent(order.order_id)}`}
                className={`qrow${order.order_id === current.order_id ? ' is-next' : ''}`}
              >
                <i
                  className={`qrow-state${label.tone === 't-negative' ? ' is-retry' : ''}`}
                  aria-hidden="true"
                />
                <span className="qrow-who">
                  <span className="qrow-name">{order.customer_name ?? 'Customer'}</span>
                  <span className="qrow-city">{order.city ?? '—'}</span>
                </span>
                <span className="qrow-money">
                  <span className="qrow-amount mono">{plainMoney(order.total_amount)}</span>
                  <span className="qrow-time mono">{clock(order.created_at)}</span>
                </span>
              </Link>
            );
          })}
          <div className="rail-foot">
            <Key>J</Key>
            <Key>K</Key>
            move through the queue
          </div>
        </nav>

        <main className="main">
          <section className="card">
            <div className="call-head">
              <span className="mono">
                {current.order_number ?? current.order_id} · placed {clock(current.created_at)} ·
                attempt {current.call_attempts + 1} of 3
              </span>
              <span className="badge">{current.payment_mode ?? 'COD'}</span>
            </div>

            <div className="call-name">{current.customer_name ?? 'Customer'}</div>
            <div className="call-place">
              {[current.city, current.state, str(r['pincode'])].filter(Boolean).join(', ')}
            </div>

            <div className="dial">
              {phone ? (
                <a
                  className="dial-number mono"
                  href={`tel:${current.customer_phone}`}
                  id="k-dial"
                >
                  {phone}
                </a>
              ) : (
                <span className="dial-number mono t-muted">no number on file</span>
              )}
              {phone ? (
                <a className="btn btn-accent" href={`tel:${current.customer_phone}`}>
                  <Phone size={18} aria-hidden="true" />
                  Dial
                  <Key>D</Key>
                </a>
              ) : null}
            </div>

            <hr className="rule" />

            <div className="facts" style={{ marginTop: 24 }}>
              <div>
                <div className="fact-label">Order value</div>
                <div className="fact-value mono">{money(current.total_amount)}</div>
              </div>
              <div>
                <div className="fact-label">Items</div>
                <div className="fact-value mono">{current.item_count ?? 1}</div>
              </div>
              <div>
                <div className="fact-label">What they bought</div>
                <div className="fact-value">{itemSummary(current)}</div>
              </div>
              <div>
                <div className="fact-label">ShopDeck status</div>
                <div className="fact-value mono">{current.status ?? '—'}</div>
              </div>
            </div>

            <hr className="rule" />

            <form action={recordCallAction} className="actions">
              <input type="hidden" name="order_id" value={current.order_id} />
              <button type="submit" name="outcome" value="confirmed" className="btn btn-accent" id="k-confirm">
                <Check size={18} aria-hidden="true" />
                Confirm
                <Key>C</Key>
              </button>
              <button type="submit" name="outcome" value="refused" className="btn btn-danger" id="k-refuse">
                <X size={18} aria-hidden="true" />
                Refused
                <Key>X</Key>
              </button>
              <button type="submit" name="outcome" value="call_back" className="btn" id="k-callback">
                <RotateCcw size={18} aria-hidden="true" />
                Call back
                <Key>B</Key>
              </button>
              <Link href={`/?at=${encodeURIComponent(next.order_id)}`} className="btn btn-ghost" id="k-skip">
                <ChevronsRight size={18} aria-hidden="true" />
                Skip
                <Key>S</Key>
              </Link>
            </form>
          </section>

          <p className="thesis">
            Every action has a key. A seller clearing ninety calls should never reach for the mouse.
          </p>

          <div className="during">
            <section className="panel">
              <div className="panel-head">
                <MapPin size={16} aria-hidden="true" />
                Read this back to them
              </div>
              <div className="addr">{addressLines(current).join('\n')}</div>
              <Link
                href={`/orders/${encodeURIComponent(current.order_id)}`}
                className="panel-head"
                style={{ marginTop: 12, marginBottom: 0, textDecoration: 'none' }}
              >
                <Pencil size={14} aria-hidden="true" />
                Open the full order
                <Key>O</Key>
              </Link>
            </section>

            <section className="panel">
              <div className="panel-head">
                <X size={16} aria-hidden="true" />
                If they say no, why
              </div>
              <div className="reasons">
                {[
                  ['1', 'Ordered by mistake'],
                  ['2', 'Found it cheaper'],
                  ['3', 'Will not be home'],
                  ['4', 'Wants to pay online'],
                ].map(([key, label]) => (
                  <span className="reason" key={key}>
                    <Key>{key}</Key>
                    {label}
                  </span>
                ))}
              </div>
            </section>
          </div>

          {recent.length > 0 ? (
            <section className="recent">
              <div className="fact-label">Just done</div>
              {recent.map((order) => {
                const label = confirmationLabel(order);
                return (
                  <div className="recent-row" key={order.order_id}>
                    <span className="mono">{clock(order.updated_at)}</span>
                    <span className="who">{order.customer_name ?? 'Customer'}</span>
                    <span className={label.tone}>{label.text}</span>
                  </div>
                );
              })}
            </section>
          ) : null}
        </main>

        {dayRail}
      </div>
    </div>
  );
}

/** Shown before any ShopDeck grant exists, and before anything has synced. */
function ConnectScreen({ connected, problem }: { connected: boolean; problem?: string }) {
  return (
    <>
      <header className="bar">
        <span className="bar-mark">
          <i className={`dot${connected ? '' : ' is-off'}`} aria-hidden="true" />
          Call console
        </span>
        <span className="clock mono">{connected ? 'nothing synced yet' : 'not connected'}</span>
      </header>
      <div className="centre">
        <div className="connect-card">
          <div className="connect-badge">
            <Link2 size={20} aria-hidden="true" />
          </div>
          <div>
            <h1 style={{ fontSize: 24 }}>
              {connected ? 'Nothing synced yet' : 'Connect your ShopDeck account'}
            </h1>
            <p style={{ color: 'var(--text-2)', fontSize: 14, marginTop: 10, marginBottom: 0 }}>
              {connected
                ? 'You are connected. Pull today’s orders in and the queue fills up.'
                : 'ShopDeck signs you in through your browser. There is no API key to find and paste — approve the request once and this stays connected.'}
            </p>
          </div>

          {problem ? <div className="banner">{problem}</div> : null}

          <a className="btn btn-accent" href={connected ? '/api/sync' : '/api/auth/start'} style={{ justifyContent: 'center' }}>
            {connected ? 'Sync today’s orders' : 'Connect ShopDeck'}
          </a>

          <hr className="rule" />

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="promise">
              <b>
                <Eye size={16} aria-hidden="true" />
                Read only
              </b>
              <p>ShopDeck gives this a SELECT-only view. Nothing is ever written back to your store.</p>
            </div>
            <div className="promise">
              <b>
                <Monitor size={16} aria-hidden="true" />
                Stays on this machine
              </b>
              <p>The token is written to a file only you can read. It is never sent anywhere else.</p>
            </div>
            <div className="promise">
              <b>
                <Clock size={16} aria-hidden="true" />
                Good for about five months
              </b>
              <p>ShopDeck issues no refresh token, so you connect again around mid-May.</p>
            </div>
          </div>

          <p className="thesis" style={{ margin: 0 }}>
            Working without credentials? Mock data loads automatically until you connect.
          </p>
        </div>
      </div>
    </>
  );
}
