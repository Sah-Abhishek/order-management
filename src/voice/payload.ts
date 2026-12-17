/**
 * Reading Sarvam's campaign webhook payload.
 *
 * Sarvam POSTs one delivery per call attempt, connected or not. This file is
 * the whole translation layer between their vocabulary and ours, kept pure so
 * the rules can be tested without a server or a database.
 *
 * The convention this assumes on the agent side:
 *   - we pass  order_id           in agent_variables when placing the call;
 *   - the agent sets order_confirmation to one of
 *     confirmed | refused | call_back | wrong_number before the call ends.
 *
 * Both are checked across initial/output/final variables and metadata, because
 * which bucket a variable lands in depends on how the agent is built.
 */
import type { CallOutcome } from '../db/schema';

export interface SarvamTranscriptTurn {
  role: 'agent' | 'user';
  en_text: string;
}

/** Only the fields we read. Everything else survives in raw_json. */
export interface SarvamCallWebhook {
  app_id?: string;
  app_version?: number;
  attempt_id?: string;
  campaign_id?: string;
  cohort_id?: string;
  completion_status?: string;
  connectivity_status?: string | null;
  next_action_status?: string | null;
  failure_reason?: string | null;
  user_identifier?: string;
  user_phone_number?: string;
  agent_phone_number?: string | null;
  duration?: number | null;
  interaction_id?: string | null;
  retry_attempt?: number;
  executed_at?: string | null;
  start_datetime?: string | null;
  end_datetime?: string | null;
  initial_agent_variables?: Record<string, unknown> | null;
  final_agent_variables?: Record<string, unknown> | null;
  output_agent_variables?: Record<string, unknown> | null;
  interaction_transcript?: SarvamTranscriptTurn[] | null;
  metadata?: Record<string, unknown> | null;
}

function pick(payload: SarvamCallWebhook, key: string): { value: string; source: string } | null {
  const buckets: Array<[string, Record<string, unknown> | null | undefined]> = [
    ['output_agent_variables', payload.output_agent_variables],
    ['final_agent_variables', payload.final_agent_variables],
    ['initial_agent_variables', payload.initial_agent_variables],
    ['metadata', payload.metadata],
  ];
  for (const [source, bucket] of buckets) {
    const raw = bucket?.[key];
    if (typeof raw === 'string' && raw.trim() !== '') return { value: raw.trim(), source };
    if (typeof raw === 'number') return { value: String(raw), source };
  }
  return null;
}

/**
 * Which order this call was about.
 *
 * Never matched by phone number: one customer with two orders on the same day
 * is common in D2C, and on outbound calls the phone is the thing we dialled,
 * not an identifier of what we dialled about.
 */
export function resolveOrderId(payload: SarvamCallWebhook): { orderId: string | null; source: string } {
  const found = pick(payload, 'order_id');
  return found ? { orderId: found.value, source: found.source } : { orderId: null, source: 'none' };
}

const SAID: Record<string, CallOutcome> = {
  confirmed: 'confirmed_by_agent',
  confirm: 'confirmed_by_agent',
  yes: 'confirmed_by_agent',
  refused: 'refused',
  refuse: 'refused',
  cancelled: 'refused',
  cancel: 'refused',
  no: 'refused',
  call_back: 'call_back_later',
  callback: 'call_back_later',
  call_back_later: 'call_back_later',
  later: 'call_back_later',
  wrong_number: 'wrong_number',
  wrong: 'wrong_number',
};

/**
 * What we record for this attempt.
 *
 * A null outcome is a deliberate answer, not a failure: the call connected but
 * the agent did not come away with a clear decision. Those go back to a human
 * rather than being written down as a confirmation - which is the whole defence
 * against a customer saying "haan haan theek hai" to end an unwanted call and
 * the parcel shipping on the strength of it.
 */
export function resolveOutcome(payload: SarvamCallWebhook): {
  outcome: CallOutcome | null;
  source: string;
} {
  const connectivity = (payload.connectivity_status ?? '').toLowerCase();

  if (connectivity !== 'connected') {
    // busy, no_answer, failed and null all mean the same thing to a seller:
    // nobody was reached, try again. failure_reason keeps the detail.
    return { outcome: 'no_answer', source: `connectivity_status=${connectivity || 'null'}` };
  }

  const said = pick(payload, 'order_confirmation');
  if (!said) return { outcome: null, source: 'connected, no order_confirmation variable' };

  const mapped = SAID[said.value.toLowerCase().replace(/[\s-]+/g, '_')];
  if (!mapped) return { outcome: null, source: `connected, unrecognised "${said.value}"` };

  return { outcome: mapped, source: `${said.source}.order_confirmation=${said.value}` };
}

/** The flat row we store. Everything nullable except the delivery itself. */
export function toAttemptRow(payload: SarvamCallWebhook, rawBody: string, receivedAt: string) {
  const { orderId } = resolveOrderId(payload);
  const { outcome, source } = resolveOutcome(payload);
  return {
    attempt_id: payload.attempt_id ?? null,
    order_id: orderId,
    interaction_id: payload.interaction_id ?? null,
    campaign_id: payload.campaign_id ?? null,
    cohort_id: payload.cohort_id ?? null,
    app_id: payload.app_id ?? null,
    app_version: payload.app_version ?? null,
    retry_attempt: payload.retry_attempt ?? 0,
    completion_status: payload.completion_status ?? null,
    connectivity_status: payload.connectivity_status ?? null,
    next_action_status: payload.next_action_status ?? null,
    failure_reason: payload.failure_reason ?? null,
    user_phone_number: payload.user_phone_number ?? null,
    agent_phone_number: payload.agent_phone_number ?? null,
    duration_seconds: payload.duration ?? null,
    executed_at: payload.executed_at ?? null,
    start_datetime: payload.start_datetime ?? null,
    end_datetime: payload.end_datetime ?? null,
    outcome,
    outcome_source: source,
    transcript_json: payload.interaction_transcript
      ? JSON.stringify(payload.interaction_transcript)
      : null,
    output_variables_json: payload.output_agent_variables
      ? JSON.stringify(payload.output_agent_variables)
      : null,
    raw_json: rawBody,
    received_at: receivedAt,
  };
}

export type CallAttemptInput = ReturnType<typeof toAttemptRow>;
