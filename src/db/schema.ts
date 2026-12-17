/**
 * SQLite schema and connection.
 *
 * Uses node:sqlite, built into Node 22.5+, so there is no native module to
 * compile. Every statement lives in orders-repo.ts; this file only owns the
 * shape of the database.
 *
 * The orders table is deliberately split in three:
 *   1. core columns  - the handful of fields any order API exposes, extracted
 *                      so the dashboard can filter and sort cheaply;
 *   2. raw_json      - ShopDeck's entire payload, kept verbatim, so no field is
 *                      ever lost to an incomplete mapping;
 *   3. confirmation  - our own columns. Sync never overwrites these.
 *
 * Once real discovery has run, promote whichever raw_json fields matter into
 * real columns: add them here and in order-mapper.ts, nothing else changes.
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const CONFIRMATION_STATUSES = [
  'pending',
  'confirmed',
  'cancelled',
  'unreachable',
  'duplicate',
] as const;
export type ConfirmationStatus = (typeof CONFIRMATION_STATUSES)[number];

export const CALL_OUTCOMES = [
  'no_answer',
  'confirmed',
  // Deliberately distinct from 'confirmed'. A voice agent scoring intent from a
  // transcript and a human hearing the customer's tone are not equally
  // reliable, and in three months you will want to know which one actually
  // predicted delivery. Merging them makes that unanswerable.
  'confirmed_by_agent',
  'refused',
  'call_back_later',
  'wrong_number',
  'switched_off',
] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number];

/**
 * What each outcome means for the order. One source of truth, so a result
 * written by the voice webhook and one typed by a human cannot disagree.
 *
 * 'pending' is not a no-op: it keeps the order in the human queue, which is
 * where an unanswered or deferred call belongs.
 */
export const CONFIRMATION_FOR_OUTCOME: Record<CallOutcome, ConfirmationStatus> = {
  confirmed: 'confirmed',
  confirmed_by_agent: 'confirmed',
  refused: 'cancelled',
  call_back_later: 'pending',
  no_answer: 'pending',
  wrong_number: 'unreachable',
  switched_off: 'pending',
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS orders (
  -- identity
  order_id            TEXT PRIMARY KEY,
  order_number        TEXT,

  -- core ShopDeck fields, extracted for filtering and display
  created_at          TEXT,
  order_date          TEXT,              -- YYYY-MM-DD, derived from created_at
  status              TEXT,
  payment_mode        TEXT,              -- COD / PREPAID
  payment_status      TEXT,
  total_amount        REAL,
  currency            TEXT,
  customer_name       TEXT,
  customer_phone      TEXT,
  city                TEXT,
  state               TEXT,
  item_count          INTEGER,

  -- the whole payload, so nothing is lost
  raw_json            TEXT NOT NULL,
  source_tool         TEXT,
  first_seen_at       TEXT NOT NULL,
  last_synced_at      TEXT NOT NULL,

  -- our own confirmation workflow: never touched by sync
  call_attempts       INTEGER NOT NULL DEFAULT 0,
  call_outcome        TEXT,
  offer_given         TEXT,
  advance_amount      REAL,
  advance_paid        INTEGER NOT NULL DEFAULT 0,   -- 0/1
  whatsapp_number     TEXT,
  confirmation_status TEXT NOT NULL DEFAULT 'pending',
  notes               TEXT,
  updated_at          TEXT
);

CREATE INDEX IF NOT EXISTS idx_orders_date    ON orders(order_date);
CREATE INDEX IF NOT EXISTS idx_orders_status  ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_payment ON orders(payment_mode);
CREATE INDEX IF NOT EXISTS idx_orders_confirm ON orders(confirmation_status);

CREATE TABLE IF NOT EXISTS sync_runs (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at      TEXT NOT NULL,
  finished_at     TEXT,
  mode            TEXT NOT NULL,          -- live / mock
  ok              INTEGER NOT NULL DEFAULT 0,
  orders_seen     INTEGER NOT NULL DEFAULT 0,
  orders_inserted INTEGER NOT NULL DEFAULT 0,
  orders_updated  INTEGER NOT NULL DEFAULT 0,
  duration_ms     INTEGER,
  error           TEXT
);

-- Every voice call attempt, one row each, kept forever.
--
-- Sarvam delivers one webhook per attempt whether or not it connected, so this
-- is the audit trail behind orders.call_outcome: attempt 1 no answer at 10:04,
-- attempt 2 reached at 14:20, each with its own transcript. orders holds only
-- the latest rollup; the evidence lives here.
--
-- attempt_id, not interaction_id, is the key: interaction_id is null when the
-- call never connected, and those attempts are exactly the ones worth keeping.
-- order_id is nullable on purpose - a signed delivery we cannot match to an
-- order is still recorded rather than dropped, so it can be inspected.
CREATE TABLE IF NOT EXISTS call_attempts (
  attempt_id            TEXT PRIMARY KEY,
  order_id              TEXT REFERENCES orders(order_id),
  interaction_id        TEXT,
  campaign_id           TEXT,
  cohort_id             TEXT,
  app_id                TEXT,
  app_version           INTEGER,
  retry_attempt         INTEGER NOT NULL DEFAULT 0,

  -- Sarvam's own words for how it went
  completion_status     TEXT,            -- completed / partial / failed
  connectivity_status   TEXT,            -- connected / busy / no_answer / failed
  next_action_status    TEXT,            -- what their retry engine will do next
  failure_reason        TEXT,

  user_phone_number     TEXT,
  agent_phone_number    TEXT,
  duration_seconds      REAL,
  executed_at           TEXT,
  start_datetime        TEXT,
  end_datetime          TEXT,

  -- our reading of it, mapped onto CALL_OUTCOMES
  outcome               TEXT,
  outcome_source        TEXT,            -- which field we read it from
  transcript_json       TEXT,
  output_variables_json TEXT,

  raw_json              TEXT NOT NULL,   -- the whole delivery, verbatim
  received_at           TEXT NOT NULL,
  applied_to_order      INTEGER NOT NULL DEFAULT 0  -- 0/1: did it move the order?
);

CREATE INDEX IF NOT EXISTS idx_calls_order    ON call_attempts(order_id);
CREATE INDEX IF NOT EXISTS idx_calls_received ON call_attempts(received_at);
CREATE INDEX IF NOT EXISTS idx_calls_campaign ON call_attempts(campaign_id);

-- Every WhatsApp bundle we send, one row per (order, product), kept forever.
--
-- The unique index is the whole point: it is what stops a customer getting
-- the same video twice when a sync re-runs, a webhook is redelivered, or the
-- seller presses the button again. Sending is not idempotent on WhatsApp's
-- side, so it has to be idempotent on ours.
--
-- A failed attempt is recorded too, with status 'failed' and the error, so a
-- retry is a deliberate act (DELETE the row, or --force) rather than a loop
-- that quietly hammers the same dead number.
CREATE TABLE IF NOT EXISTS whatsapp_sends (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id      TEXT NOT NULL REFERENCES orders(order_id),
  product_key   TEXT NOT NULL,          -- catalogue.ts ProductKey
  product_title TEXT,                   -- ShopDeck's own words, as matched
  to_number     TEXT NOT NULL,          -- E.164, as dialled
  status        TEXT NOT NULL,          -- sent / failed / skipped
  media_count   INTEGER NOT NULL DEFAULT 0,
  message_ids   TEXT,                   -- JSON array of WhatsApp message keys
  error         TEXT,
  sent_at       TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_once
  ON whatsapp_sends(order_id, product_key) WHERE status = 'sent';
CREATE INDEX IF NOT EXISTS idx_wa_order ON whatsapp_sends(order_id);
CREATE INDEX IF NOT EXISTS idx_wa_sent  ON whatsapp_sends(sent_at);

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

/** Opens the database, creating the file and schema when missing. */
export function openDb(path: string): DatabaseSync {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(SCHEMA);
  return db;
}
