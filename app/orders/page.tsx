import Link from 'next/link';
import { ChevronLeft, ChevronRight } from 'lucide-react';

import { connectionStatus } from '../../src/auth-flow';
import { getRepo } from '../../src/db/index';
import type { OrderFilters } from '../../src/db/orders-repo';
import { today } from '../../src/dates';

import { SearchBox } from '../_components/search-box';
import { TableKeys } from '../_components/table-keys';
import { TopBar } from '../_components/top-bar';
import { Key, clock, confirmationLabel, plainMoney, spacedPhone } from '../_components/ui';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 20;

type View = 'all' | 'pending' | 'confirmed' | 'cancelled' | 'call_back';

/** Each chip is a WHERE clause, so counts and paging agree by construction. */
const VIEWS: Array<{ key: View; label: string; where: OrderFilters }> = [
  { key: 'all', label: 'Everything', where: {} },
  { key: 'pending', label: 'Not called', where: { confirmationStatus: 'pending', neverCalled: true } },
  { key: 'confirmed', label: 'Confirmed', where: { confirmationStatus: 'confirmed' } },
  { key: 'cancelled', label: 'Refused', where: { confirmationStatus: 'cancelled' } },
  {
    key: 'call_back',
    label: 'Call back',
    where: { confirmationStatus: 'pending', callOutcome: 'call_back_later' },
  },
];

function hrefFor({ show, q, page }: { show: View; q: string; page: number }): string {
  const params = new URLSearchParams();
  if (show !== 'all') params.set('show', show);
  if (q !== '') params.set('q', q);
  if (page > 1) params.set('page', String(page));
  const query = params.toString();
  return query === '' ? '/orders' : `/orders?${query}`;
}

export default async function OrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ show?: string; q?: string; page?: string }>;
}) {
  const sp = await searchParams;
  const repo = getRepo();
  const status = connectionStatus();
  const date = today();

  const show: View = (VIEWS.find((v) => v.key === sp.show)?.key ?? 'all') as View;
  const q = (sp.q ?? '').trim();
  const base: OrderFilters = { date, ...(q === '' ? {} : { search: q }) };
  const where: OrderFilters = { ...base, ...VIEWS.find((v) => v.key === show)!.where };

  // counts for the chips honour the current search, so the numbers always
  // describe what clicking would actually show
  const counts = Object.fromEntries(
    VIEWS.map((v) => [v.key, repo.countOrders({ ...base, ...v.where })]),
  ) as Record<View, number>;

  const total = counts[show];
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const requested = Number.parseInt(sp.page ?? '1', 10);
  const page = Number.isFinite(requested) ? Math.min(Math.max(requested, 1), pageCount) : 1;
  const offset = (page - 1) * PAGE_SIZE;

  const rows = repo.listOrders(where, PAGE_SIZE, offset);

  // chrome figures are for the whole day, never the filtered page
  const dayTotal = repo.countOrders({ date });
  const dayPending = repo.countOrders({ date, confirmationStatus: 'pending' });
  const lastRun = repo.lastSuccessfulSyncRun();
  const serverLabel = status.serverUrl ? new URL(status.serverUrl).host : 'ShopDeck, read only';

  // the one the console would hand you next: oldest still waiting
  const waiting = repo.listOrders({ date, confirmationStatus: 'pending' }, 500);
  const nextUp = waiting[waiting.length - 1];

  const previousHref = page > 1 ? hrefFor({ show, q, page: page - 1 }) : null;
  const nextHref = page < pageCount ? hrefFor({ show, q, page: page + 1 }) : null;
  const first = total === 0 ? 0 : offset + 1;
  const last = offset + rows.length;

  return (
    <div className="app">
      <TopBar
        active="orders"
        called={dayTotal - dayPending}
        total={dayTotal}
        connected={status.connected}
        serverLabel={serverLabel}
        lastSync={lastRun ? clock(lastRun.finished_at ?? lastRun.started_at) : null}
      />
      <TableKeys previousHref={previousHref} nextHref={nextHref} />

      <main className="page">
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <div style={{ flex: 1 }}>
            <h1>All orders</h1>
            <div style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 4 }}>
              {new Intl.DateTimeFormat('en-GB', {
                timeZone: 'Asia/Kolkata',
                weekday: 'long',
                day: 'numeric',
                month: 'long',
              }).format(new Date())}
              , placed today
            </div>
          </div>
          <SearchBox show={show} initialQuery={q} />
        </div>

        <div className="filters">
          {VIEWS.map(({ key, label }) => (
            <Link
              key={key}
              href={hrefFor({ show: key, q, page: 1 })}
              className="chip"
              aria-current={key === show ? 'true' : undefined}
            >
              {label}
              <b>{counts[key]}</b>
            </Link>
          ))}
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Order</th>
                <th>Placed</th>
                <th>Customer</th>
                <th>Phone</th>
                <th>City</th>
                <th className="num">Amount</th>
                <th>ShopDeck</th>
                <th>Confirmation</th>
                <th className="num">Calls</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((order) => {
                const label = confirmationLabel(order);
                const isNext = nextUp?.order_id === order.order_id;
                const href = `/orders/${encodeURIComponent(order.order_id)}`;
                return (
                  <tr key={order.order_id} className={isNext ? 'is-next' : undefined}>
                    <td className="mono t-muted">
                      <Link href={href}>{order.order_number ?? order.order_id}</Link>
                    </td>
                    <td className="mono t-muted">{clock(order.created_at)}</td>
                    <td className="name">
                      <Link href={href}>{order.customer_name ?? 'Customer'}</Link>
                    </td>
                    <td className="mono">
                      {order.customer_phone ? (
                        <a href={`tel:${order.customer_phone}`}>{spacedPhone(order.customer_phone)}</a>
                      ) : (
                        <span className="t-muted">—</span>
                      )}
                    </td>
                    <td>{order.city ?? '—'}</td>
                    <td className="num">{plainMoney(order.total_amount)}</td>
                    <td className="mono t-muted">{order.status ?? '—'}</td>
                    <td className={isNext ? 't-accent' : label.tone}>
                      {isNext ? 'next to call' : label.text}
                    </td>
                    <td className="num t-muted">{order.call_attempts}/3</td>
                  </tr>
                );
              })}
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="t-muted" style={{ padding: 24 }}>
                    {q === ''
                      ? 'Nothing in this view yet.'
                      : `Nothing matches “${q}”. Try a name, a phone number or an order id.`}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>

        <div className="pager">
          <span className="pager-count">
            {total === 0 ? 'Nothing to show' : `${first}–${last} of ${total} shown`}
            {pageCount > 1 ? ` · page ${page} of ${pageCount}` : ''}
          </span>

          {pageCount > 1 ? (
            <div className="pager-controls">
              {previousHref ? (
                <Link href={previousHref} className="btn btn-sm" rel="prev">
                  <ChevronLeft size={16} aria-hidden="true" />
                  Previous
                  <Key>[</Key>
                </Link>
              ) : (
                <span className="btn btn-sm is-disabled" aria-disabled="true">
                  <ChevronLeft size={16} aria-hidden="true" />
                  Previous
                  <Key>[</Key>
                </span>
              )}
              {nextHref ? (
                <Link href={nextHref} className="btn btn-sm" rel="next">
                  Next
                  <ChevronRight size={16} aria-hidden="true" />
                  <Key>]</Key>
                </Link>
              ) : (
                <span className="btn btn-sm is-disabled" aria-disabled="true">
                  Next
                  <ChevronRight size={16} aria-hidden="true" />
                  <Key>]</Key>
                </span>
              )}
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}
