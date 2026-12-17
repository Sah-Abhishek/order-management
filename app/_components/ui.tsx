import type { ReactNode } from 'react';

const IST = 'Asia/Kolkata';

/**
 * The signature of this direction. Every action a seller can take carries the
 * key that fires it — if something has no key, it does not belong on the
 * console at all.
 */
export function Key({ children }: { children: ReactNode }) {
  return <kbd className="key">{children}</kbd>;
}

export function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="stat">
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}

/** Indian grouping: 1,23,456 rather than 123,456. */
export function money(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return `₹${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(value)}`;
}

export function plainMoney(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(value);
}

/** Wall-clock time in the seller's day, not the server's. */
export function clock(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: IST,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

export function longStamp(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: IST,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

export function dayStamp(date = new Date()): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: IST,
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

/** +919876543210 → +91 98765 43210, so it can be read aloud in groups. */
export function spacedPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  const local = digits.length > 10 ? digits.slice(-10) : digits;
  const cc = digits.length > 10 ? digits.slice(0, digits.length - 10) : '';
  if (local.length !== 10) return raw;
  return `${cc ? `+${cc} ` : ''}${local.slice(0, 5)} ${local.slice(5)}`;
}

/**
 * Plain words for a stored outcome. A seller reads "no answer", never
 * "no_answer" — the database spelling never reaches the screen.
 */
export const OUTCOME_WORDS: Record<string, string> = {
  confirmed: 'confirmed',
  confirmed_by_agent: 'confirmed by agent',
  refused: 'refused',
  no_answer: 'no answer',
  call_back_later: 'call back later',
  wrong_number: 'wrong number',
  switched_off: 'phone switched off',
};

export function confirmationLabel(row: {
  confirmation_status: string;
  call_outcome: string | null;
  call_attempts: number;
}): { text: string; tone: string } {
  if (row.confirmation_status === 'confirmed') {
    return row.call_outcome === 'confirmed_by_agent'
      ? { text: 'confirmed by agent', tone: 't-positive' }
      : { text: 'confirmed', tone: 't-positive' };
  }
  if (row.confirmation_status === 'cancelled') {
    return { text: row.call_outcome === 'refused' ? 'refused' : 'cancelled', tone: 't-negative' };
  }
  if (row.confirmation_status === 'unreachable') return { text: 'unreachable', tone: 't-negative' };
  if (row.confirmation_status === 'duplicate') return { text: 'duplicate', tone: 't-muted' };
  if (row.call_outcome === 'call_back_later') return { text: 'call back later', tone: 't-waiting' };
  if (row.call_outcome === 'no_answer') return { text: 'no answer, retry', tone: 't-negative' };
  if (row.call_attempts > 0 && row.call_outcome) {
    return { text: OUTCOME_WORDS[row.call_outcome] ?? row.call_outcome, tone: 't-muted' };
  }
  return { text: 'not called', tone: 't-muted' };
}
