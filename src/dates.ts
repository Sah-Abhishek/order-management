/**
 * Dates, in the seller's timezone.
 *
 * Indian sellers think in IST days. Bucketing by UTC would push an order placed
 * at 9pm IST into the next day, so "orders today" would be wrong every evening.
 * Every date in this project is an IST calendar date.
 */
export const SELLER_TIMEZONE = process.env['SELLER_TIMEZONE'] ?? 'Asia/Kolkata';

const DATE_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: SELLER_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** YYYY-MM-DD for the seller's today. */
export function today(): string {
  return DATE_FORMAT.format(new Date());
}

/** The seller-local calendar date of an ISO timestamp, or null if unparseable. */
export function toSellerDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    const match = /^(\d{4}-\d{2}-\d{2})/.exec(value);
    return match?.[1] ?? null;
  }
  return DATE_FORMAT.format(parsed);
}

const TIME_FORMAT = new Intl.DateTimeFormat('en-IN', {
  timeZone: SELLER_TIMEZONE,
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
});

/** "14 Dec, 05:30 pm" in the seller's timezone. */
export function formatTimestamp(value: string | null | undefined): string {
  if (!value) return '-';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return TIME_FORMAT.format(parsed);
}

const MONEY_FORMAT = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
});

export function formatMoney(value: number | null | undefined): string {
  return value === null || value === undefined ? '-' : MONEY_FORMAT.format(value);
}

/** "3 minutes ago", for the last-synced line. */
export function formatRelative(value: string | null | undefined): string {
  if (!value) return 'never';
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) return value;
  const seconds = Math.round((Date.now() - then) / 1000);
  if (seconds < 10) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}
