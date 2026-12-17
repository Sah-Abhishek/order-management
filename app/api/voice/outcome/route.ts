/**
 * POST /api/voice/outcome
 *
 * Where a call attempt lands. Point the campaign's webhook_config at this URL
 * and the webhook fires once per attempt, connected or not.
 *
 * Use a stored webhook config (webhook_id), not an inline url: only stored
 * configs are signed, and this endpoint refuses anything it cannot verify.
 * Sarvam shows the signing secret once, when the config is created.
 *
 * The endpoint is intentionally dull. It verifies, stores, and returns what it
 * did. Deciding whether an outcome may overwrite a human's decision lives in
 * CallsRepo, and mapping Sarvam's vocabulary onto ours lives in voice/payload,
 * so both can be tested without a request.
 */
import { revalidatePath } from 'next/cache';

import { loadVoiceConfig } from '../../../../src/config';
import { getCallsRepo } from '../../../../src/db/index';
import { toAttemptRow, type SarvamCallWebhook } from '../../../../src/voice/payload';
import { verifySarvamDelivery } from '../../../../src/voice/verify';

export const dynamic = 'force-dynamic';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

export async function POST(request: Request): Promise<Response> {
  const { webhookSecret } = loadVoiceConfig();
  if (!webhookSecret) {
    return json({ error: 'SARVAM_WEBHOOK_SECRET is not set on the server' }, 503);
  }

  // The raw bytes, not request.json(): the HMAC covers exactly what was sent,
  // and re-serialising parsed JSON changes key order and whitespace.
  const rawBody = Buffer.from(await request.arrayBuffer());

  const verdict = verifySarvamDelivery({
    secret: webhookSecret,
    signatureHeader: request.headers.get('sarvam-signature'),
    timestampHeader: request.headers.get('sarvam-timestamp'),
    rawBody,
  });
  if (!verdict.ok) {
    return json({ error: verdict.reason }, verdict.status);
  }

  let payload: SarvamCallWebhook;
  try {
    payload = JSON.parse(rawBody.toString('utf8')) as SarvamCallWebhook;
  } catch {
    return json({ error: 'body is not valid JSON' }, 400);
  }
  if (!payload.attempt_id) {
    return json({ error: 'attempt_id is required' }, 422);
  }

  const row = toAttemptRow(payload, rawBody.toString('utf8'), new Date().toISOString());

  let result;
  try {
    result = getCallsRepo().recordAttempt(row);
  } catch (error) {
    // A 500 is the right answer: Sarvam retries, and we would rather have the
    // delivery again than lose it.
    const message = error instanceof Error ? error.message : 'unknown error';
    return json({ error: `could not store the attempt: ${message}` }, 500);
  }

  if (result.appliedToOrder) {
    revalidatePath('/');
    revalidatePath('/orders');
    if (row.order_id) revalidatePath(`/orders/${row.order_id}`);
  }

  return json({
    ok: true,
    attempt_id: result.attemptId,
    duplicate: !result.firstDelivery,
    order_matched: result.orderMatched,
    applied_to_order: result.appliedToOrder,
    outcome: row.outcome,
    note: result.note,
  });
}
