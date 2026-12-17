'use server';

/**
 * Server actions: the only writes the dashboard performs.
 *
 * "Sync now" calls the same runSyncNow() the scheduled job uses, so the button
 * and the cron path can never drift apart.
 */
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { disconnect } from '../src/auth-flow';
import { getRepo } from '../src/db/index';
import { CONFIRMATION_STATUSES, type ConfirmationStatus } from '../src/db/schema';
import { runSyncNow } from '../src/sync-core';
import { today } from '../src/dates';

export async function syncNowAction(): Promise<void> {
  const repo = getRepo();
  await runSyncNow(repo, today());
  revalidatePath('/');
}

/**
 * Forgets the stored ShopDeck grant. The seller can reconnect from the same
 * card; nothing in the database is touched, so synced orders stay put.
 */
export async function disconnectAction(): Promise<void> {
  disconnect();
  revalidatePath('/');
}

function optionalText(form: FormData, key: string): string | null {
  const value = form.get(key);
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function optionalNumber(form: FormData, key: string): number | null {
  const raw = optionalText(form, key);
  if (raw === null) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

export async function updateConfirmationAction(form: FormData): Promise<void> {
  const orderId = optionalText(form, 'order_id');
  if (!orderId) throw new Error('order_id is required');

  const status = optionalText(form, 'confirmation_status') ?? 'pending';
  if (!CONFIRMATION_STATUSES.includes(status as ConfirmationStatus)) {
    throw new Error(`Unknown confirmation status: ${status}`);
  }

  getRepo().updateConfirmation(orderId, {
    confirmation_status: status as ConfirmationStatus,
    call_attempts: optionalNumber(form, 'call_attempts') ?? 0,
    call_outcome: optionalText(form, 'call_outcome'),
    offer_given: optionalText(form, 'offer_given'),
    advance_amount: optionalNumber(form, 'advance_amount'),
    advance_paid: form.get('advance_paid') === 'on',
    whatsapp_number: optionalText(form, 'whatsapp_number'),
    notes: optionalText(form, 'notes'),
  });

  revalidatePath('/');
  revalidatePath(`/orders/${orderId}`);
}

/**
 * The console's four outcome keys. One call, one row, one attempt counted.
 *
 * Skip is deliberately absent: it moves the seller on without claiming the
 * customer was reached, so it writes nothing.
 */
const OUTCOME_EFFECTS = {
  confirmed: { status: 'confirmed', outcome: 'confirmed' },
  refused: { status: 'cancelled', outcome: 'refused' },
  call_back: { status: 'pending', outcome: 'call_back_later' },
  no_answer: { status: 'pending', outcome: 'no_answer' },
} as const;

export type ConsoleOutcome = keyof typeof OUTCOME_EFFECTS;

export async function recordCallAction(form: FormData): Promise<void> {
  const orderId = optionalText(form, 'order_id');
  if (!orderId) throw new Error('order_id is required');

  const key = optionalText(form, 'outcome') as ConsoleOutcome | null;
  if (!key || !(key in OUTCOME_EFFECTS)) {
    throw new Error(`Unknown outcome: ${key ?? '(none)'}`);
  }
  const effect = OUTCOME_EFFECTS[key];

  const repo = getRepo();
  const order = repo.getOrder(orderId);
  if (!order) throw new Error(`No such order: ${orderId}`);

  repo.updateConfirmation(orderId, {
    confirmation_status: effect.status as ConfirmationStatus,
    call_outcome: effect.outcome,
    call_attempts: order.call_attempts + 1,
    notes: optionalText(form, 'notes') ?? order.notes,
  });

  revalidatePath('/');
  revalidatePath('/orders');
  revalidatePath(`/orders/${orderId}`);
}

/**
 * The full record from the order page: the outcome plus everything a seller
 * agreed on the call. Confirmation status is derived from the outcome rather
 * than asked for twice — two fields that must agree are one field.
 */
export async function saveCallDetailAction(form: FormData): Promise<void> {
  const orderId = optionalText(form, 'order_id');
  if (!orderId) throw new Error('order_id is required');

  const key = optionalText(form, 'outcome') as ConsoleOutcome | null;
  if (!key || !(key in OUTCOME_EFFECTS)) {
    throw new Error(`Unknown outcome: ${key ?? '(none)'}`);
  }
  const effect = OUTCOME_EFFECTS[key];

  getRepo().updateConfirmation(orderId, {
    confirmation_status: effect.status as ConfirmationStatus,
    call_outcome: effect.outcome,
    call_attempts: optionalNumber(form, 'call_attempts') ?? 0,
    offer_given: optionalText(form, 'offer_given'),
    advance_amount: optionalNumber(form, 'advance_amount'),
    advance_paid: form.get('advance_paid') === 'on',
    whatsapp_number: optionalText(form, 'whatsapp_number'),
    notes: optionalText(form, 'notes'),
  });

  revalidatePath('/');
  revalidatePath('/orders');
  revalidatePath(`/orders/${orderId}`);
  redirect('/');
}
