/**
 * The call_attempts table: every voice call attempt, stored once.
 *
 * Two properties this file is built around.
 *
 * Idempotency. Sarvam re-delivers failed webhooks - up to 200 attempts per
 * retry request - so the same attempt_id can arrive many times. Writes upsert
 * on attempt_id, and orders.call_attempts is recomputed as a COUNT rather than
 * incremented, so a hundred re-deliveries still leave the count at one.
 *
 * Deference to the human. The rollup onto orders only applies while the order
 * is still 'pending'. If a seller has already called and recorded a decision,
 * a late webhook is stored as evidence but does not overwrite them.
 */
import type { DatabaseSync } from 'node:sqlite';

import type { CallAttemptInput } from '../voice/payload';
import { CONFIRMATION_FOR_OUTCOME, type CallOutcome } from './schema';

export interface CallAttemptRow {
  attempt_id: string;
  order_id: string | null;
  interaction_id: string | null;
  campaign_id: string | null;
  cohort_id: string | null;
  app_id: string | null;
  app_version: number | null;
  retry_attempt: number;
  completion_status: string | null;
  connectivity_status: string | null;
  next_action_status: string | null;
  failure_reason: string | null;
  user_phone_number: string | null;
  agent_phone_number: string | null;
  duration_seconds: number | null;
  executed_at: string | null;
  start_datetime: string | null;
  end_datetime: string | null;
  outcome: string | null;
  outcome_source: string | null;
  transcript_json: string | null;
  output_variables_json: string | null;
  raw_json: string;
  received_at: string;
  applied_to_order: number;
}

export interface RecordResult {
  attemptId: string;
  /** False when this attempt_id had already been delivered. */
  firstDelivery: boolean;
  /** False when order_id was missing or names an order we do not hold. */
  orderMatched: boolean;
  /** Did it move the order's confirmation status? */
  appliedToOrder: boolean;
  note: string;
}

const COLUMNS = [
  'attempt_id', 'order_id', 'interaction_id', 'campaign_id', 'cohort_id', 'app_id',
  'app_version', 'retry_attempt', 'completion_status', 'connectivity_status',
  'next_action_status', 'failure_reason', 'user_phone_number', 'agent_phone_number',
  'duration_seconds', 'executed_at', 'start_datetime', 'end_datetime', 'outcome',
  'outcome_source', 'transcript_json', 'output_variables_json', 'raw_json', 'received_at',
] as const;

export class CallsRepo {
  constructor(private readonly db: DatabaseSync) {}

  recordAttempt(input: CallAttemptInput): RecordResult {
    const attemptId = input.attempt_id;
    if (!attemptId) throw new Error('attempt_id is required');

    const known = input.order_id
      ? this.db.prepare('SELECT confirmation_status FROM orders WHERE order_id = ?').get(input.order_id)
      : undefined;
    const orderMatched = known !== undefined;
    // Never fail the insert on an unknown order: a signed delivery we cannot
    // place is still evidence, and dropping it loses the only copy.
    const orderId = orderMatched ? input.order_id : null;

    const existing = this.db
      .prepare('SELECT attempt_id FROM call_attempts WHERE attempt_id = ?')
      .get(attemptId);
    const firstDelivery = existing === undefined;

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const placeholders = COLUMNS.map(() => '?').join(', ');
      const updates = COLUMNS.filter((c) => c !== 'attempt_id')
        .map((c) => `${c} = excluded.${c}`)
        .join(', ');
      this.db
        .prepare(
          `INSERT INTO call_attempts (${COLUMNS.join(', ')}) VALUES (${placeholders})
           ON CONFLICT(attempt_id) DO UPDATE SET ${updates}`,
        )
        .run(
          attemptId, orderId, input.interaction_id, input.campaign_id, input.cohort_id,
          input.app_id, input.app_version, input.retry_attempt, input.completion_status,
          input.connectivity_status, input.next_action_status, input.failure_reason,
          input.user_phone_number, input.agent_phone_number, input.duration_seconds,
          input.executed_at, input.start_datetime, input.end_datetime, input.outcome,
          input.outcome_source, input.transcript_json, input.output_variables_json,
          input.raw_json, input.received_at,
        );

      let appliedToOrder = false;
      let note: string;

      if (!orderMatched || orderId === null) {
        note = input.order_id
          ? `stored, but order_id ${input.order_id} is not in this database`
          : 'stored, but the delivery carried no order_id';
      } else {
        // Always true up the attempt count, even for calls nobody answered:
        // an unanswered call is still an attempt the seller made.
        this.db
          .prepare(
            `UPDATE orders
                SET call_attempts = (SELECT COUNT(*) FROM call_attempts WHERE order_id = ?)
              WHERE order_id = ?`,
          )
          .run(orderId, orderId);

        const outcome = input.outcome as CallOutcome | null;
        if (outcome === null) {
          note = `connected but undecided (${input.outcome_source}) - left for a human`;
        } else {
          const status = CONFIRMATION_FOR_OUTCOME[outcome];
          const result = this.db
            .prepare(
              `UPDATE orders
                  SET call_outcome = ?, confirmation_status = ?, updated_at = ?
                WHERE order_id = ? AND confirmation_status = 'pending'`,
            )
            .run(outcome, status, input.received_at, orderId);
          appliedToOrder = Number(result.changes) > 0;
          note = appliedToOrder
            ? `order marked ${status} (${outcome})`
            : 'stored, but a human had already decided this order - left untouched';
        }

        if (appliedToOrder) {
          this.db
            .prepare('UPDATE call_attempts SET applied_to_order = 1 WHERE attempt_id = ?')
            .run(attemptId);
        }
      }

      this.db.exec('COMMIT');
      return { attemptId, firstDelivery, orderMatched, appliedToOrder, note };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  listAttempts(orderId: string): CallAttemptRow[] {
    return this.db
      .prepare(
        `SELECT * FROM call_attempts WHERE order_id = ?
          ORDER BY retry_attempt ASC, received_at ASC`,
      )
      .all(orderId) as unknown as CallAttemptRow[];
  }

  recentAttempts(limit = 20): CallAttemptRow[] {
    return this.db
      .prepare('SELECT * FROM call_attempts ORDER BY received_at DESC LIMIT ?')
      .all(limit) as unknown as CallAttemptRow[];
  }

  /** Deliveries we accepted but could not place against an order. */
  unmatchedAttempts(limit = 50): CallAttemptRow[] {
    return this.db
      .prepare('SELECT * FROM call_attempts WHERE order_id IS NULL ORDER BY received_at DESC LIMIT ?')
      .all(limit) as unknown as CallAttemptRow[];
  }

  countAttempts(orderId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS c FROM call_attempts WHERE order_id = ?')
      .get(orderId) as { c: number } | undefined;
    return row?.c ?? 0;
  }
}
