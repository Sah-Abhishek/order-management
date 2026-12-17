/**
 * ShopDeck's MCP server is a read-only SQL window onto the seller's BigQuery
 * warehouse, not an orders API. There is no list_orders: you call `query_data`
 * with a SELECT and a date range per table, and the server scopes every table
 * to the calling seller before your SQL runs.
 *
 * What that means for us:
 *   - we choose the columns, so the mapper has almost nothing to guess;
 *   - every call is metered (a dry run prices it, then it is refused if it does
 *     not fit the daily scan budget), so the SELECT stays narrow on purpose;
 *   - one row per LINE ITEM, so orders are aggregated with GROUP BY order_id.
 *
 * Shapes here come from a real discovery run on 15 Dec 2026 — see
 * discovery/REPORT.md.
 */

/** Tables the orders query touches. Each needs its own date range. */
export const ORDER_TABLES = ['order_line_items', 'customer_info', 'order_summary'] as const;

/**
 * Today's orders, one row each.
 *
 * `order_line_items` is the spine: it carries status, payment, the customer's
 * name and the money. `customer_info` adds the phone and delivery address
 * (decrypted server-side) and joins 1:1 on seller_group_id — which, confusingly,
 * is the line item's unique id in this table and the storefront id in others.
 * `order_summary` supplies the authoritative order total.
 *
 * Column aliases are deliberately the names our own schema uses, so the mapper
 * recognises them without guessing.
 */
export const ORDERS_QUERY = `
SELECT
  li.order_id                            AS order_id,
  MIN(li.createdat)                      AS created_at,
  MAX(li.updatedat)                      AS updated_at,
  ANY_VALUE(li.seller_last_status)       AS status,
  ANY_VALUE(li.customer_last_status)     AS customer_status,
  ANY_VALUE(li.payment_mode)             AS payment_mode,
  ANY_VALUE(li.payment_status)           AS payment_status,
  ANY_VALUE(li.customer_name)            AS customer_name,
  ANY_VALUE(ci.customer_number)          AS customer_phone,
  ANY_VALUE(ci.drop_city)                AS city,
  ANY_VALUE(ci.drop_state)               AS state,
  ANY_VALUE(ci.drop_pincode)             AS pincode,
  ANY_VALUE(ci.drop_house_number)        AS address_house,
  ANY_VALUE(ci.drop_addr)                AS address_line,
  ANY_VALUE(li.awb_no)                   AS awb_no,
  ANY_VALUE(li.call_status)              AS shopdeck_call_status,
  LOGICAL_OR(li.duplicate_flag)          AS duplicate_flag,
  SUM(li.quantity)                       AS items,
  STRING_AGG(li.product_name, ' + ')     AS products,
  ANY_VALUE(os.total_amount)             AS total_amount,
  SUM(li.selling_price * li.quantity)    AS items_value,
  ANY_VALUE(li.cod_charge)               AS cod_charge,
  ANY_VALUE(li.delivery_fees)            AS delivery_fees,
  ANY_VALUE(li.prepaid_amount)           AS prepaid_amount,
  ANY_VALUE(li.coupon_code)              AS coupon_code,
  ANY_VALUE(li.platform)                 AS platform,
  ANY_VALUE(li.expected_delivery_date)   AS expected_delivery_date,
  ANY_VALUE(li.delivery_time)            AS delivered_at,
  ANY_VALUE(li.cancel_time)              AS cancelled_at,
  ANY_VALUE(li.cancelled_by)             AS cancelled_by,
  ANY_VALUE(li.cancellation_reason_code) AS cancellation_reason,
  ANY_VALUE(li.rto_initiated)            AS rto_initiated_at
FROM order_line_items li
LEFT JOIN customer_info ci ON ci.seller_group_id = li.seller_group_id
LEFT JOIN order_summary os ON os.order_id = li.order_id
GROUP BY li.order_id
ORDER BY created_at DESC
`.trim();

export interface TableRange {
  table_name: string;
  dateRange: { startDate: string; endDate: string };
}

/** Date ranges are IST calendar dates, which is what our `today()` returns. */
export function tablesIncluded(
  startDate: string,
  endDate: string = startDate,
  tables: readonly string[] = ORDER_TABLES,
): TableRange[] {
  return tables.map((table_name) => ({ table_name, dateRange: { startDate, endDate } }));
}

export interface ScanCost {
  bytesScanned?: number;
  scanned?: string;
  remaining?: string;
  resetsAt?: string;
}

export interface QueryResult {
  rows: Record<string, unknown>[];
  rowCount: number;
  scanCost?: ScanCost;
}

/**
 * BigQuery hands timestamps back as `{ value: "2026-12-15T05:56:53.000Z" }`
 * rather than a bare string. Flatten those so everything downstream sees plain
 * values; anything else is left exactly as it came.
 */
export function unwrapValues(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value as object).length === 1 &&
      'value' in (value as object)
    ) {
      out[key] = (value as { value: unknown }).value;
    } else {
      out[key] = value;
    }
  }
  return out;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Reads the `{ rowCount, rows, scan_cost }` envelope query_data returns. */
export function parseQueryResult(payload: unknown): QueryResult {
  const envelope = asRecord(payload);
  if (!envelope) return { rows: [], rowCount: 0 };

  const raw = Array.isArray(envelope['rows']) ? (envelope['rows'] as unknown[]) : [];
  const rows = raw.map((row) => unwrapValues(asRecord(row) ?? {}));

  const cost = asRecord(envelope['scan_cost']);
  const scanCost: ScanCost | undefined = cost
    ? {
        ...(typeof cost['bytes_scanned'] === 'number'
          ? { bytesScanned: cost['bytes_scanned'] }
          : {}),
        ...(typeof cost['bytes_scanned_readable'] === 'string'
          ? { scanned: cost['bytes_scanned_readable'] }
          : {}),
        ...(typeof cost['budget_remaining_readable'] === 'string'
          ? { remaining: cost['budget_remaining_readable'] }
          : {}),
        ...(typeof cost['budget_resets_at_readable'] === 'string'
          ? { resetsAt: cost['budget_resets_at_readable'] }
          : {}),
      }
    : undefined;

  return {
    rows,
    rowCount: typeof envelope['rowCount'] === 'number' ? envelope['rowCount'] : rows.length,
    ...(scanCost ? { scanCost } : {}),
  };
}
