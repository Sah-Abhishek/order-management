import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

// Exercises the voice webhook end to end against a COPY of the database, so a
// run never touches real orders.
//
//   npm run test:voice            (expects the dev server on :3000)
//
// The server must be pointed at the same copy:
//   SHOPDECK_DB_PATH=/tmp/voice-test.db npm run dev
const BASE = process.env.VOICE_TEST_BASE ?? 'http://localhost:3000';
const DB = process.env.TEST_DB;
if (!DB) {
  console.error('Set TEST_DB to the database the server is using (a copy, never data/shopdeck.db).');
  process.exit(2);
}
if (DB.endsWith('data/shopdeck.db')) {
  console.error('Refusing to run against the real database. Copy it first.');
  process.exit(2);
}

const env = Object.fromEntries(
  readFileSync('.env', 'utf8').split('\n')
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
);
const SECRET = env.SARVAM_WEBHOOK_SECRET;
const TOOLKEY = env.VOICE_TOOL_KEY;

const db = () => new DatabaseSync(DB, { readOnly: true });
const order = (id) => db().prepare(
  'select confirmation_status, call_outcome, call_attempts from orders where order_id = ?').get(id);
const attempts = (id) => db().prepare(
  'select count(*) c from call_attempts where order_id = ?').get(id).c;

function sign(body, { secret = SECRET, skewSeconds = 0 } = {}) {
  const ts = Math.floor(Date.now() / 1000) + skewSeconds;
  const mac = createHmac('sha256', secret).update(`${ts}.` + body).digest('hex');
  return { 'Sarvam-Signature': `sha256=${mac}`, 'Sarvam-Timestamp': String(ts) };
}

async function post(payload, opts = {}) {
  const body = JSON.stringify(payload);
  const headers = { 'content-type': 'application/json', ...sign(body, opts), ...(opts.headers ?? {}) };
  const res = await fetch(`${BASE}/api/voice/outcome`, { method: 'POST', body, headers });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, json };
}

function attempt(over = {}) {
  return {
    app_id: 'order-confirmation', app_version: 1, experiment: null,
    attempt_id: `test-${Math.random().toString(36).slice(2, 10)}`,
    campaign_id: 'test-campaign', cohort_id: 'test-cohort',
    completion_status: 'completed', connectivity_status: 'connected',
    next_action_status: null, failure_reason: null,
    user_identifier: 'u-1', user_phone_number: '+910000000000',
    agent_phone_number: '+918040000000', duration: 42.5,
    interaction_id: '20261215/aaaa-10:30:00-bbbb', retry_attempt: 0,
    executed_at: new Date().toISOString(), start_datetime: new Date().toISOString(),
    end_datetime: new Date().toISOString(),
    initial_agent_variables: {}, final_agent_variables: null,
    output_agent_variables: { order_confirmation: 'confirmed' },
    interaction_transcript: [{ role: 'agent', en_text: 'Confirming your order.' },
                             { role: 'user', en_text: 'Yes, please send it.' }],
    metadata: null, ...over,
  };
}

const results = [];
const check = (name, pass, detail) => { results.push({ name, pass, detail }); 
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`); };

// pick three untouched pending orders from the copy
const pending = db().prepare(
  "select order_id from orders where confirmation_status='pending' and call_attempts=0 limit 3").all();
const [A, B, C] = pending.map((r) => r.order_id);

console.log('\n── signature and replay ──');
{
  const r = await post(attempt(), { secret: 'wrong-secret-entirely-aaaaaaaaaaaaaaaa' });
  check('bad signature is rejected', r.status === 401, `status ${r.status}`);
}
{
  const r = await post(attempt(), { skewSeconds: -3600 });
  check('hour-old delivery is rejected (replay guard)', r.status === 401, r.json?.error);
}
{
  const r = await post(attempt(), { skewSeconds: 3600 });
  check('future-dated delivery is rejected', r.status === 401, r.json?.error);
}
{
  const body = JSON.stringify(attempt());
  const res = await fetch(`${BASE}/api/voice/outcome`, {
    method: 'POST', body, headers: { 'content-type': 'application/json' } });
  check('unsigned delivery is rejected', res.status === 401, `status ${res.status}`);
}

console.log('\n── a confirmed call moves the order ──');
const idA = `test-confirm-${Date.now()}`;
{
  const before = order(A);
  const r = await post(attempt({ attempt_id: idA, initial_agent_variables: { order_id: A } }));
  const after = order(A);
  check('accepted', r.status === 200 && r.json?.ok === true, r.json?.note);
  check('order marked confirmed_by_agent, not confirmed',
    after.confirmation_status === 'confirmed' && after.call_outcome === 'confirmed_by_agent',
    `${before.confirmation_status}/${before.call_outcome} -> ${after.confirmation_status}/${after.call_outcome}`);
  check('attempt count is 1', after.call_attempts === 1, `call_attempts=${after.call_attempts}`);
  check('transcript stored', db().prepare(
    'select transcript_json from call_attempts where attempt_id = ?').get(idA).transcript_json !== null);
}

console.log('\n── re-delivery is idempotent ──');
{
  for (let i = 0; i < 5; i++) await post(attempt({ attempt_id: idA, initial_agent_variables: { order_id: A } }));
  const after = order(A);
  check('5 re-deliveries do not inflate the count', after.call_attempts === 1,
    `call_attempts=${after.call_attempts}`);
  check('only one row stored', attempts(A) === 1, `rows=${attempts(A)}`);
  const r = await post(attempt({ attempt_id: idA, initial_agent_variables: { order_id: A } }));
  check('reports it as a duplicate', r.json?.duplicate === true);
}

console.log('\n── a call nobody answered ──');
{
  const r = await post(attempt({
    order_id: B, connectivity_status: 'no_answer', completion_status: 'failed',
    duration: null, interaction_id: null, interaction_transcript: null,
    output_agent_variables: null, next_action_status: 'retry',
    initial_agent_variables: { order_id: B } }));
  const after = order(B);
  check('accepted', r.status === 200, r.json?.note);
  check('counted as an attempt', after.call_attempts === 1, `call_attempts=${after.call_attempts}`);
  check('order stays pending for a retry', after.confirmation_status === 'pending',
    `status=${after.confirmation_status}`);
  check('outcome recorded as no_answer', after.call_outcome === 'no_answer', `outcome=${after.call_outcome}`);
}

console.log('\n── connected but the agent got no clear answer ──');
{
  const r = await post(attempt({
    output_agent_variables: { sentiment: 'unclear' },
    initial_agent_variables: { order_id: C } }));
  const after = order(C);
  check('accepted', r.status === 200, r.json?.note);
  check('NOT written down as confirmed', after.confirmation_status === 'pending',
    `status=${after.confirmation_status}, outcome=${after.call_outcome}`);
  check('left for a human', r.json?.applied_to_order === false && r.json?.outcome === null);
}

console.log('\n── a human already decided ──');
{
  const w = new DatabaseSync(DB);
  w.prepare("update orders set confirmation_status='cancelled', call_outcome='refused', updated_at=? where order_id=?")
   .run(new Date().toISOString(), B);
  const r = await post(attempt({ attempt_id: `test-late-${Date.now()}`,
    initial_agent_variables: { order_id: B } }));
  const after = order(B);
  check('late webhook does not overwrite the human',
    after.confirmation_status === 'cancelled' && after.call_outcome === 'refused',
    r.json?.note);
  check('still stored as evidence', attempts(B) === 2, `rows=${attempts(B)}`);
}

console.log('\n── a delivery we cannot place ──');
{
  const r = await post(attempt({ initial_agent_variables: { order_id: 'no-such-order-99999' } }));
  check('accepted rather than dropped', r.status === 200 && r.json?.order_matched === false, r.json?.note);
  const unmatched = db().prepare('select count(*) c from call_attempts where order_id is null').get().c;
  check('kept for inspection', unmatched >= 1, `${unmatched} unmatched row(s)`);
}

console.log('\n── the mid-call lookup ──');
{
  const bad = await fetch(`${BASE}/api/voice/order?order_id=${A}`, { headers: { 'X-Voice-Key': 'nope' } });
  check('wrong key is rejected', bad.status === 401, `status ${bad.status}`);
  const none = await fetch(`${BASE}/api/voice/order?order_id=${A}`);
  check('missing key is rejected', none.status === 401, `status ${none.status}`);
  const ok = await fetch(`${BASE}/api/voice/order?order_id=${A}`, { headers: { 'X-Voice-Key': TOOLKEY } });
  const body = await ok.json();
  check('correct key is accepted', ok.status === 200 && body.found === true);
  check('carries what the agent must say',
    typeof body.customer_name === 'string' && typeof body.amount_spoken === 'string'
      && typeof body.payment_mode === 'string' && body.items !== undefined,
    `"${body.amount_spoken}", ${body.payment_mode}`);
  check('flags an order already settled', body.already_decided === true,
    `already_decided=${body.already_decided}`);
  const missing = await fetch(`${BASE}/api/voice/order?order_id=nope`, { headers: { 'X-Voice-Key': TOOLKEY } });
  check('unknown order returns found:false', missing.status === 404);
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) { console.log('FAILED:'); failed.forEach((f) => console.log('  -', f.name, f.detail ?? '')); process.exit(1); }
