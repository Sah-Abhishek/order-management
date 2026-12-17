import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft, Check, Phone, PhoneOff, RotateCcw, X } from 'lucide-react';

import { connectionStatus } from '../../../src/auth-flow';
import { getRepo } from '../../../src/db/index';
import type { OrderRow } from '../../../src/db/orders-repo';
import { today } from '../../../src/dates';

import { saveCallDetailAction } from '../../actions';
import { TopBar } from '../../_components/top-bar';
import { Key, clock, longStamp, money, spacedPhone } from '../../_components/ui';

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

function text(value: unknown): string | null {
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  return null;
}

/** The outcome a seller picks, and what each one means for the order. */
const OUTCOMES: Array<{ key: string; label: string; stored: string[]; Icon: typeof Check }> = [
  { key: 'confirmed', label: 'Confirmed', stored: ['confirmed'], Icon: Check },
  { key: 'refused', label: 'Refused', stored: ['refused'], Icon: X },
  { key: 'no_answer', label: 'No answer', stored: ['no_answer', 'switched_off'], Icon: PhoneOff },
  { key: 'call_back', label: 'Call back', stored: ['call_back_later'], Icon: RotateCcw },
];

export default async function OrderDetailPage({
  params,
}: {
  params: Promise<{ orderId: string }>;
}) {
  const { orderId } = await params;
  const repo = getRepo();
  const order = repo.getOrder(decodeURIComponent(orderId));
  if (!order) notFound();

  const status = connectionStatus();
  const all = repo.listOrders({ date: today() }, 500);
  const called = all.filter((o) => o.confirmation_status !== 'pending').length;
  const lastRun = repo.lastSuccessfulSyncRun();
  const serverLabel = status.serverUrl ? new URL(status.serverUrl).host : 'ShopDeck, read only';

  const r = raw(order);
  const street = [text(r['address_house']), text(r['address_line'])].filter(Boolean).join(', ');
  const address = [street, [order.city, order.state].filter(Boolean).join(', '), text(r['pincode'])]
    .filter(Boolean)
    .join(', ');

  const selected =
    OUTCOMES.find((o) => order.call_outcome && o.stored.includes(order.call_outcome))?.key ?? null;

  const facts: Array<[string, string | null]> = [
    ['Customer', order.customer_name],
    ['Phone', spacedPhone(order.customer_phone)],
    ['Address', address || null],
    ['Order id', order.order_number ?? order.order_id],
    ['Placed', longStamp(order.created_at)],
    ['ShopDeck status', order.status],
    ['Payment', [order.payment_mode, order.payment_status].filter(Boolean).join(', ') || null],
    ['Order value', money(order.total_amount)],
    ['Items', `${order.item_count ?? 1}${text(r['products']) ? ` · ${text(r['products'])}` : ''}`],
    ['ShopDeck call status', text(r['shopdeck_call_status']) ?? 'not attempted'],
    ['Duplicate flag', text(r['duplicate_flag']) ?? 'no'],
    ['Courier AWB', text(r['awb_no'])],
  ];

  return (
    <div className="app">
      <TopBar
        active="orders"
        called={called}
        total={all.length}
        connected={status.connected}
        serverLabel={serverLabel}
        lastSync={lastRun ? clock(lastRun.finished_at ?? lastRun.started_at) : null}
      />

      <main className="page">
        <Link href="/orders" className="panel-head" style={{ marginBottom: 0, textDecoration: 'none' }}>
          <ArrowLeft size={16} aria-hidden="true" />
          Back to all orders
          <Key>esc</Key>
        </Link>

        <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <h1>{order.customer_name ?? 'Customer'}</h1>
            <div className="mono" style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 4 }}>
              {order.order_number ?? order.order_id} · placed {longStamp(order.created_at)} ·{' '}
              {[order.city, order.state].filter(Boolean).join(', ') || 'no city on file'}
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div className="mono" style={{ fontSize: 24, fontWeight: 500, letterSpacing: '-0.02em' }}>
              {money(order.total_amount)}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {(order.payment_mode ?? 'COD').toLowerCase() === 'cod'
                ? 'cash on delivery'
                : (order.payment_mode ?? '').toLowerCase()}
            </div>
          </div>
          {order.customer_phone ? (
            <a className="btn btn-accent" href={`tel:${order.customer_phone}`}>
              <Phone size={18} aria-hidden="true" />
              Dial {spacedPhone(order.customer_phone)}
            </a>
          ) : null}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 420px', gap: 20, alignItems: 'start' }}>
          <form action={saveCallDetailAction} className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <input type="hidden" name="order_id" value={order.order_id} />

            <div>
              <div style={{ fontSize: 15, fontWeight: 500 }}>What happened on the call</div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 3 }}>
                Saved to your database only. Nothing is written back to ShopDeck.
              </div>
            </div>

            <div>
              <span className="field-label">Outcome</span>
              <div className="choices">
                {OUTCOMES.map(({ key, label, Icon }) => (
                  <label className="choice" key={key}>
                    <input
                      type="radio"
                      name="outcome"
                      value={key}
                      required
                      defaultChecked={selected === key}
                    />
                    <Icon size={18} aria-hidden="true" />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="pair">
              <div>
                <label className="field-label" htmlFor="call_attempts">
                  Attempts so far
                </label>
                <input
                  className="input mono"
                  id="call_attempts"
                  name="call_attempts"
                  type="number"
                  min={0}
                  max={9}
                  defaultValue={order.call_attempts}
                />
              </div>
              <div>
                <label className="field-label" htmlFor="offer_given">
                  Discount offered
                </label>
                <input
                  className="input"
                  id="offer_given"
                  name="offer_given"
                  defaultValue={order.offer_given ?? ''}
                  placeholder="₹150 off, free shipping…"
                />
              </div>
            </div>

            <div className="pair">
              <div>
                <label className="field-label" htmlFor="advance_amount">
                  Advance taken
                </label>
                <input
                  className="input mono"
                  id="advance_amount"
                  name="advance_amount"
                  type="number"
                  min={0}
                  defaultValue={order.advance_amount ?? ''}
                  placeholder="0"
                />
              </div>
              <div>
                <label className="field-label" htmlFor="whatsapp_number">
                  WhatsApp number
                </label>
                <input
                  className="input mono"
                  id="whatsapp_number"
                  name="whatsapp_number"
                  defaultValue={order.whatsapp_number ?? order.customer_phone ?? ''}
                />
              </div>
            </div>

            <label className="field-label" style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 0 }}>
              <input type="checkbox" name="advance_paid" defaultChecked={order.advance_paid === 1} />
              The advance has actually arrived
            </label>

            <div>
              <label className="field-label" htmlFor="notes">
                Notes
              </label>
              <textarea
                className="input"
                id="notes"
                name="notes"
                defaultValue={order.notes ?? ''}
                placeholder="What they said, in your own words."
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 4 }}>
              <button type="submit" className="btn btn-accent">
                <Check size={18} aria-hidden="true" />
                Save and call the next one
                <Key>enter</Key>
              </button>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                {order.updated_at ? `Last saved ${clock(order.updated_at)}` : 'Not recorded yet'}
              </span>
            </div>
          </form>

          <section className="panel">
            <div>
              <div style={{ fontSize: 15, fontWeight: 500 }}>What ShopDeck knows</div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 3, marginBottom: 12 }}>
                Read only. 80 columns are available; these are the ones that matter.
              </div>
            </div>
            <dl className="dl">
              {facts
                .filter(([, value]) => value !== null && value !== '')
                .map(([label, value]) => (
                  <div className="dl-row" key={label}>
                    <dt>{label}</dt>
                    <dd className={label === 'Customer' ? undefined : 'mono'}>{value}</dd>
                  </div>
                ))}
            </dl>
            <p className="thesis" style={{ marginTop: 16, marginBottom: 0 }}>
              The full row is kept verbatim in raw_json — nothing is lost to the mapping.
            </p>
          </section>
        </div>
      </main>
    </div>
  );
}
