/**
 * Maps an order payload of unknown shape onto the core columns.
 *
 * ShopDeck's real field names are not known yet, so this resolves each column
 * by matching candidate field names anywhere in the payload, preferring the
 * shallowest match. The untouched payload is always stored in raw_json too, so
 * a miss here loses nothing.
 *
 * ---------------------------------------------------------------------------
 * THIS IS THE FILE TO EDIT once `npm run discover` has run against the real
 * ShopDeck server. Replace the guessing with the actual field names from
 * section 5 of discovery/REPORT.md.
 * ---------------------------------------------------------------------------
 */
import { toSellerDate } from '../dates';

export interface MappedOrder {
  orderId: string;
  orderNumber: string | null;
  createdAt: string | null;
  orderDate: string | null;
  status: string | null;
  paymentMode: string | null;
  paymentStatus: string | null;
  totalAmount: number | null;
  currency: string | null;
  customerName: string | null;
  customerPhone: string | null;
  city: string | null;
  state: string | null;
  itemCount: number | null;
  /** Seeds our whatsapp_number column on first insert. */
  whatsappNumber: string | null;
  raw: unknown;
  sourceTool: string;
}

interface Entry {
  path: string;
  key: string;
  value: string | number | boolean;
  depth: number;
}

/** Flattens scalars, remembering how deep each one was found. */
function flatten(node: unknown, path = '', depth = 0, out: Entry[] = []): Entry[] {
  if (depth > 6 || node === null || node === undefined) return out;
  if (Array.isArray(node)) {
    node.slice(0, 5).forEach((item, index) => flatten(item, `${path}[${index}]`, depth + 1, out));
    return out;
  }
  if (typeof node === 'object') {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      const here = path ? `${path}.${key}` : key;
      if (value === null) continue;
      if (typeof value === 'object') {
        flatten(value, here, depth + 1, out);
      } else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        out.push({ path: here, key, value, depth });
      }
    }
  }
  return out;
}

interface ResolveOptions {
  /** Exact key names that win over the length tie-break, best first. */
  prefer?: string[];
  /** Only consider paths whose prefix matches, e.g. the customer object. */
  within?: RegExp;
  /** Skip paths that match, e.g. line items when looking for a total. */
  without?: RegExp;
}

function resolve(entries: Entry[], pattern: RegExp, options: ResolveOptions = {}): Entry | undefined {
  const candidates = entries
    .filter((entry) => pattern.test(entry.key))
    .filter((entry) => (options.within ? options.within.test(entry.path) : true))
    .filter((entry) => (options.without ? !options.without.test(entry.path) : true))
    .sort((a, b) => a.depth - b.depth || a.path.length - b.path.length);

  // Shortest-name-wins is a decent tie-break, but it is wrong when a near-miss
  // is shorter than the real thing: ShopDeck's rows carry both `status` and
  // `state` (the delivery state), and `state` would win on length alone and
  // fill the status column with "Rajasthan". An exact name always beats it.
  for (const name of options.prefer ?? []) {
    const exact = candidates.find((entry) => entry.key.toLowerCase() === name);
    if (exact) return exact;
  }
  return candidates[0];
}

function asString(entry: Entry | undefined): string | null {
  if (!entry) return null;
  const value = String(entry.value).trim();
  return value === '' ? null : value;
}

function asNumber(entry: Entry | undefined): number | null {
  if (!entry) return null;
  if (typeof entry.value === 'number') return entry.value;
  const cleaned = String(entry.value).replace(/[^0-9.-]/g, '');
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

/** COD vs PREPAID, from whatever the server calls it. */
function normalisePaymentMode(raw: string | null, entries: Entry[]): string | null {
  if (raw) {
    const value = raw.toLowerCase();
    if (/\b(cod|cash|cash_?on_?delivery)\b/.test(value)) return 'COD';
    if (/(prepaid|paid|online|upi|card|netbanking|wallet|razorpay)/.test(value)) return 'PREPAID';
    if (value === 'true') return 'COD';
    if (value === 'false') return 'PREPAID';
    return raw.toUpperCase();
  }
  // Some APIs only expose a boolean flag.
  const flag = resolve(entries, /^(is_?cod|cod|cash_?on_?delivery)$/i);
  if (flag) return flag.value === true || String(flag.value) === 'true' ? 'COD' : 'PREPAID';
  return null;
}

function toIso(raw: string | null): { iso: string | null; date: string | null } {
  if (!raw) return { iso: null, date: null };
  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) {
    // order_date is the seller's calendar date, not UTC's: an order at 9pm IST
    // belongs to that day, not to tomorrow.
    return { iso: parsed.toISOString(), date: toSellerDate(parsed.toISOString()) };
  }
  // Already a bare date, or a format Date cannot parse: keep it as given.
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(raw);
  return { iso: raw, date: match?.[1] ?? null };
}

function countItems(payload: unknown, entries: Entry[]): number | null {
  if (payload !== null && typeof payload === 'object') {
    for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
      if (/^(items|line_?items|products|order_?items)$/i.test(key) && Array.isArray(value)) {
        return value.length;
      }
    }
  }
  return asNumber(resolve(entries, /^(item_?count|items_?count|line_?items_?count|total_?items)$/i));
}

const CUSTOMER_SCOPE = /customer|buyer|billing|shipping|contact|consignee|recipient|address/i;
const ITEM_SCOPE = /items?\[|line_?items?\[|products?\[/i;

/**
 * Returns the mapped order, or undefined when the payload has no usable id -
 * which is the one field we cannot do without, since it is the primary key.
 */
export function mapOrder(payload: unknown, sourceTool: string): MappedOrder | undefined {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return undefined;
  const entries = flatten(payload);

  const orderId = asString(resolve(entries, /^(order_?id|orderId|id|order_?code|reference_?id)$/i));
  if (!orderId) return undefined;

  const createdRaw = asString(
    resolve(entries, /^(created_at|createdAt|order_?date|placed_at|placed_on|created_on|created|date)$/i),
  );
  const { iso, date } = toIso(createdRaw);

  const paymentModeRaw = asString(
    resolve(entries, /^(payment_?mode|payment_?method|payment_?type|mode_?of_?payment)$/i),
  );

  const phone = asString(
    resolve(entries, /^(customer_?phone|phone|mobile|phone_?number|mobile_?number|contact_?(no|num|number)|msisdn)$/i, {
      without: ITEM_SCOPE,
    }),
  );

  return {
    orderId,
    orderNumber: asString(
      resolve(entries, /^(order_?number|order_?no|display_?id|invoice_?number|name)$/i, { without: ITEM_SCOPE }),
    ),
    createdAt: iso,
    orderDate: date,
    status: asString(
      resolve(entries, /^(status|order_?status|state|fulfilment_?status|fulfillment_?status)$/i, {
        prefer: ['status', 'order_status', 'seller_last_status'],
      }),
    ),
    paymentMode: normalisePaymentMode(paymentModeRaw, entries),
    paymentStatus: asString(resolve(entries, /^(payment_?status|financial_?status|paid_?status)$/i)),
    totalAmount: asNumber(
      resolve(
        entries,
        /^(total_?amount|grand_?total|order_?total|payable_?amount|net_?amount|total|amount|total_?price)$/i,
        { without: ITEM_SCOPE },
      ),
    ),
    currency: asString(resolve(entries, /^(currency|currency_?code)$/i)) ?? 'INR',
    customerName: asString(
      resolve(entries, /^(customer_?name|buyer_?name|full_?name|contact_?name|recipient_?name|name)$/i, {
        within: CUSTOMER_SCOPE,
      }),
    ),
    customerPhone: phone,
    city: asString(resolve(entries, /^(city|town|district)$/i)),
    state: asString(resolve(entries, /^(state|province|region)$/i)),
    itemCount: countItems(payload, entries),
    whatsappNumber: asString(resolve(entries, /^(whatsapp_?number|whatsapp|wa_?number)$/i)) ?? phone,
    raw: payload,
    sourceTool,
  };
}
