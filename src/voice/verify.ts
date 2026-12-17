/**
 * Verifying that a webhook delivery really came from Sarvam.
 *
 * Sarvam signs every delivery made through a stored webhook config:
 *   Sarvam-Signature: sha256=<hex>   HMAC-SHA256 of "<timestamp>." + raw body
 *   Sarvam-Timestamp: <unix seconds> the same value used inside the signature
 *
 * Two rules this file exists to enforce:
 *   1. The HMAC is computed over the RAW request bytes. Parsing the JSON and
 *      re-serialising it changes key order and whitespace, and the signature
 *      stops matching for reasons that are very hard to debug.
 *   2. Deliveries older than five minutes are rejected, so a captured request
 *      cannot be replayed later.
 *
 * Note: deliveries sent to an inline `url` rather than a stored webhook config
 * are NOT signed. This endpoint refuses those - see the route.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export const MAX_DELIVERY_AGE_SECONDS = 300;

export type VerifyResult =
  | { ok: true }
  | { ok: false; status: number; reason: string };

export function verifySarvamDelivery(input: {
  secret: string;
  signatureHeader: string | null;
  timestampHeader: string | null;
  rawBody: Buffer;
  /** Seconds since the epoch; injectable so the rules can be tested. */
  nowSeconds?: number;
}): VerifyResult {
  const { secret, signatureHeader, timestampHeader, rawBody } = input;
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);

  if (!signatureHeader || !timestampHeader) {
    return { ok: false, status: 401, reason: 'missing Sarvam-Signature or Sarvam-Timestamp' };
  }

  const timestamp = Number.parseInt(timestampHeader, 10);
  if (!Number.isFinite(timestamp)) {
    return { ok: false, status: 401, reason: 'Sarvam-Timestamp is not a unix timestamp' };
  }

  // Future-dated deliveries are as suspect as stale ones.
  const age = now - timestamp;
  if (Math.abs(age) > MAX_DELIVERY_AGE_SECONDS) {
    return { ok: false, status: 401, reason: `delivery is ${age}s old, outside the 5 minute window` };
  }

  // Note the secret is used whole, `whsec_` prefix included - Sarvam's docs are
  // explicit about that, and stripping it produces a signature that never matches.
  const digest = createHmac('sha256', secret)
    .update(Buffer.concat([Buffer.from(`${timestamp}.`, 'utf8'), rawBody]))
    .digest('hex');

  // Sarvam's API reference documents the header as `sha256=<hex>`, while the
  // settings page describes a bare hex comparison. Accept either rather than
  // reject every delivery over a prefix.
  const candidates = [`sha256=${digest}`, digest];
  const provided = Buffer.from(signatureHeader.trim(), 'utf8');
  const matched = candidates.some((candidate) => {
    const expected = Buffer.from(candidate, 'utf8');
    return expected.length === provided.length && timingSafeEqual(expected, provided);
  });
  if (!matched) {
    return { ok: false, status: 401, reason: 'signature does not match' };
  }

  return { ok: true };
}

/** Constant-time comparison for the shared key on the mid-call lookup tool. */
export function secretMatches(provided: string | null, expected: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
