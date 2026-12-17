/**
 * Every SQL statement in the project lives here.
 *
 * Nothing above this layer knows SQLite exists: the dashboard and sync talk to
 * these methods only. Moving to Postgres means rewriting this one file.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { MappedOrder } from './order-mapper';
import { CONFIRMATION_STATUSES, type ConfirmationStatus } from './schema';

export interface OrderRow {
  order_id: string;
  order_number: string | null;
  created_at: string | null;
  order_date: string | null;
  status: string | null;
  payment_mode: string | null;
  payment_status: string | null;
  total_amount: number | null;
  currency: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  city: string | null;
  state: string | null;
  item_count: number | null;
  raw_json: string;
  source_tool: string | null;
  first_seen_at: string;
  last_synced_at: string;
  call_attempts: number;
  call_outcome: string | null;
  offer_given: string | null;
  advance_amount: number | null;
  advance_paid: number;
  whatsapp_number: string | null;
  confirmation_status: string;
  notes: string | null;
  updated_at: string | null;
}

export interface OrderFilters {
  date?: string;
  status?: string;
  paymentMode?: string;
  confirmationStatus?: string;
  search?: string;
  /** Exact stored outcome, e.g. 'call_back_later'. */
  callOutcome?: string;
  /** Only orders nobody has attempted yet. */
  neverCalled?: boolean;
}

export interface Stats {
  orders: number;
  cod: number;
  prepaid: number;
  pendingConfirmation: number;
  confirmed: number;
  cancelled: number;
  totalValue: number;
}

export interface SyncRun {
  id: number;
  started_at: string;
  finished_at: string | null;
  mode: string;
  ok: number;
  orders_seen: number;
  orders_inserted: number;
  orders_updated: number;
  duration_ms: number | null;
  error: string | null;
}

export interface ConfirmationPatch {
  call_attempts?: number;
  call_outcome?: string | null;
  offer_given?: string | null;
  advance_amount?: number | null;
  advance_paid?: boolean;
  whatsapp_number?: string | null;
  confirmation_status?: ConfirmationStatus;
  notes?: string | null;
}

/** Columns a user may edit. Anything else is rejected, so no SQL is built from input. */
const EDITABLE_COLUMNS = [
  'call_attempts',
  'call_outcome',
  'offer_given',
  'advance_amount',
  'advance_paid',
  'whatsapp_number',
  'confirmation_status',
  'notes',
] as const;

type SqlValue = string | number | null;

function buildWhere(filters: OrderFilters): { clause: string; params: SqlValue[] } {
  const conditions: string[] = [];
  const params: SqlValue[] = [];

  if (filters.date) {
    conditions.push('order_date = ?');
    params.push(filters.date);
  }
  if (filters.status) {
    conditions.push('status = ?');
    params.push(filters.status);
  }
  if (filters.paymentMode) {
    conditions.push('payment_mode = ?');
    params.push(filters.paymentMode);
  }
  if (filters.confirmationStatus) {
    conditions.push('confirmation_status = ?');
    params.push(filters.confirmationStatus);
  }
  if (filters.callOutcome) {
    conditions.push('call_outcome = ?');
    params.push(filters.callOutcome);
  }
  if (filters.neverCalled) {
    conditions.push('call_attempts = 0');
  }
  if (filters.search) {
    conditions.push(
      '(order_id LIKE ? OR order_number LIKE ? OR customer_name LIKE ? OR customer_phone LIKE ? OR city LIKE ?)',
    );
    const needle = `%${filters.search}%`;
    params.push(needle, needle, needle, needle, needle);
  }

  return {
    clause: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '',
    params,
  };
}

export class OrdersRepo {
  constructor(private readonly db: DatabaseSync) {}

  // -- writes from sync ----------------------------------------------------

  /**
   * Inserts or updates one order by order_id.
   *
   * Only ShopDeck-owned columns are overwritten: call_attempts, notes and the
   * rest of the confirmation workflow survive every sync. whatsapp_number is
   * seeded on insert and then left alone, since the seller may have corrected it.
   */
  upsert(order: MappedOrder, syncedAt = new Date().toISOString()): 'inserted' | 'updated' {
    const exists = this.db.prepare('SELECT 1 FROM orders WHERE order_id = ?').get(order.orderId) !== undefined;

    this.db
      .prepare(
        `INSERT INTO orders (
           order_id, order_number, created_at, order_date, status, payment_mode, payment_status,
           total_amount, currency, customer_name, customer_phone, city, state, item_count,
           raw_json, source_tool, first_seen_at, last_synced_at, whatsapp_number
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(order_id) DO UPDATE SET
           order_number   = excluded.order_number,
           created_at     = excluded.created_at,
           order_date     = excluded.order_date,
           status         = excluded.status,
           payment_mode   = excluded.payment_mode,
           payment_status = excluded.payment_status,
           total_amount   = excluded.total_amount,
           currency       = excluded.currency,
           customer_name  = excluded.customer_name,
           customer_phone = excluded.customer_phone,
           city           = excluded.city,
           state          = excluded.state,
           item_count     = excluded.item_count,
           raw_json       = excluded.raw_json,
           source_tool    = excluded.source_tool,
           last_synced_at = excluded.last_synced_at`,
      )
      .run(
        order.orderId,
        order.orderNumber,
        order.createdAt,
        order.orderDate,
        order.status,
        order.paymentMode,
        order.paymentStatus,
        order.totalAmount,
        order.currency,
        order.customerName,
        order.customerPhone,
        order.city,
        order.state,
        order.itemCount,
        JSON.stringify(order.raw),
        order.sourceTool,
        syncedAt,
        syncedAt,
        order.whatsappNumber,
      );

    return exists ? 'updated' : 'inserted';
  }

  /** Wraps a batch in one transaction, so a failure part-way leaves no half state. */
  transaction<T>(work: () => T): T {
    this.db.exec('BEGIN');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  // -- reads for the dashboard --------------------------------------------

  listOrders(filters: OrderFilters = {}, limit = 200, offset = 0): OrderRow[] {
    const { clause, params } = buildWhere(filters);
    return this.db
      .prepare(
        `SELECT * FROM orders ${clause}
         ORDER BY COALESCE(created_at, first_seen_at) DESC, order_id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as unknown as OrderRow[];
  }

  countOrders(filters: OrderFilters = {}): number {
    const { clause, params } = buildWhere(filters);
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM orders ${clause}`).get(...params) as
      | { n: number }
      | undefined;
    return row?.n ?? 0;
  }

  getOrder(orderId: string): OrderRow | undefined {
    return this.db.prepare('SELECT * FROM orders WHERE order_id = ?').get(orderId) as
      | unknown as OrderRow
      | undefined;
  }

  /** The stat cards. Scoped by the same filters as the table beneath them. */
  stats(filters: OrderFilters = {}): Stats {
    const { clause, params } = buildWhere(filters);
    const row = this.db
      .prepare(
        `SELECT
           COUNT(*)                                                            AS orders,
           COALESCE(SUM(payment_mode = 'COD'), 0)                              AS cod,
           COALESCE(SUM(payment_mode = 'PREPAID'), 0)                          AS prepaid,
           COALESCE(SUM(confirmation_status = 'pending'), 0)                   AS pendingConfirmation,
           COALESCE(SUM(confirmation_status = 'confirmed'), 0)                 AS confirmed,
           COALESCE(SUM(LOWER(COALESCE(status, '')) IN ('cancelled','canceled','rto')), 0) AS cancelled,
           COALESCE(SUM(total_amount), 0)                                      AS totalValue
         FROM orders ${clause}`,
      )
      .get(...params) as unknown as Stats | undefined;

    return (
      row ?? {
        orders: 0,
        cod: 0,
        prepaid: 0,
        pendingConfirmation: 0,
        confirmed: 0,
        cancelled: 0,
        totalValue: 0,
      }
    );
  }

  /** Distinct values, for the filter dropdowns. */
  /**
   * Orders per hour of the seller's day, with how many are still unconfirmed.
   *
   * created_at is stored as UTC; the shift puts each order in the IST hour the
   * seller actually took it, which is the hour they care about when deciding
   * when to make calls.
   */
  ordersByHour(filters: OrderFilters = {}): Array<{ hour: number; orders: number; pending: number }> {
    const { clause, params } = buildWhere(filters);
    const rows = this.db
      .prepare(
        `SELECT
           CAST(strftime('%H', datetime(created_at, '+5 hours', '+30 minutes')) AS INTEGER) AS hour,
           COUNT(*)                                                      AS orders,
           COALESCE(SUM(confirmation_status = 'pending'), 0)             AS pending
         FROM orders ${clause}
         GROUP BY hour
         ORDER BY hour`,
      )
      .all(...params) as unknown as Array<{ hour: number; orders: number; pending: number }>;

    const byHour = new Map(rows.map((row) => [row.hour, row]));
    return Array.from({ length: 24 }, (_, hour) => byHour.get(hour) ?? { hour, orders: 0, pending: 0 });
  }

  /** Where the day's orders are going, busiest first. */
  topCities(
    filters: OrderFilters = {},
    limit = 6,
  ): Array<{ city: string; orders: number; value: number }> {
    const { clause, params } = buildWhere(filters);
    const where = clause ? `${clause} AND city IS NOT NULL` : 'WHERE city IS NOT NULL';
    return this.db
      .prepare(
        `SELECT city, COUNT(*) AS orders, COALESCE(SUM(total_amount), 0) AS value
         FROM orders ${where}
         GROUP BY city
         ORDER BY orders DESC, value DESC
         LIMIT ?`,
      )
      .all(...params, limit) as unknown as Array<{ city: string; orders: number; value: number }>;
  }

  facets(): { dates: string[]; statuses: string[]; paymentModes: string[] } {
    const column = (name: 'order_date' | 'status' | 'payment_mode', order: 'ASC' | 'DESC') =>
      (
        this.db
          .prepare(
            `SELECT DISTINCT ${name} AS value FROM orders WHERE ${name} IS NOT NULL ORDER BY value ${order}`,
          )
          .all() as unknown as Array<{ value: string }>
      ).map((row) => row.value);

    return {
      dates: column('order_date', 'DESC'),
      statuses: column('status', 'ASC'),
      paymentModes: column('payment_mode', 'ASC'),
    };
  }

  // -- the confirmation workflow -------------------------------------------

  updateConfirmation(orderId: string, patch: ConfirmationPatch): boolean {
    const sets: string[] = [];
    const params: SqlValue[] = [];

    for (const column of EDITABLE_COLUMNS) {
      if (!(column in patch)) continue;
      const value = patch[column];
      if (value === undefined) continue;
      if (column === 'confirmation_status' && !CONFIRMATION_STATUSES.includes(value as ConfirmationStatus)) {
        throw new Error(`Unknown confirmation_status: ${String(value)}`);
      }
      sets.push(`${column} = ?`);
      params.push(typeof value === 'boolean' ? (value ? 1 : 0) : (value as SqlValue));
    }

    if (sets.length === 0) return false;
    sets.push('updated_at = ?');
    params.push(new Date().toISOString(), orderId);

    const result = this.db.prepare(`UPDATE orders SET ${sets.join(', ')} WHERE order_id = ?`).run(...params);
    return Number(result.changes) > 0;
  }

  // -- sync bookkeeping ----------------------------------------------------

  startSyncRun(mode: 'live' | 'mock'): number {
    const result = this.db
      .prepare('INSERT INTO sync_runs (started_at, mode) VALUES (?, ?)')
      .run(new Date().toISOString(), mode);
    return Number(result.lastInsertRowid);
  }

  finishSyncRun(
    id: number,
    outcome: { ok: boolean; seen: number; inserted: number; updated: number; durationMs: number; error?: string },
  ): void {
    this.db
      .prepare(
        `UPDATE sync_runs
            SET finished_at = ?, ok = ?, orders_seen = ?, orders_inserted = ?,
                orders_updated = ?, duration_ms = ?, error = ?
          WHERE id = ?`,
      )
      .run(
        new Date().toISOString(),
        outcome.ok ? 1 : 0,
        outcome.seen,
        outcome.inserted,
        outcome.updated,
        outcome.durationMs,
        outcome.error ?? null,
        id,
      );
  }

  lastSyncRun(): SyncRun | undefined {
    return this.db.prepare('SELECT * FROM sync_runs ORDER BY id DESC LIMIT 1').get() as
      | unknown as SyncRun
      | undefined;
  }

  lastSuccessfulSyncRun(): SyncRun | undefined {
    return this.db.prepare('SELECT * FROM sync_runs WHERE ok = 1 ORDER BY id DESC LIMIT 1').get() as
      | unknown as SyncRun
      | undefined;
  }
}
