/**
 * GET /api/voice/order?order_id=...
 *
 * The mid-call lookup. Configure this as an API tool on the Sarvam agent with
 * "When should this tool run?" set to *During conversation*, so the agent can
 * read the order back to the customer in their own words rather than reciting
 * variables it was handed at dial time.
 *
 * Authentication is a shared key in X-Voice-Key, compared in constant time.
 * Sarvam stores it as an api_key credential, so it never sits in the agent
 * definition in plain text. With VOICE_TOOL_KEY unset the endpoint refuses
 * everything: a half-configured deployment must not answer questions about
 * customers' orders.
 */
import { getCallsRepo, getRepo } from '../../../../src/db/index';
import { loadVoiceConfig } from '../../../../src/config';
import { secretMatches } from '../../../../src/voice/verify';

export const dynamic = 'force-dynamic';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

function text(value: unknown): string | null {
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  if (typeof value === 'number') return String(value);
  return null;
}

export async function GET(request: Request): Promise<Response> {
  const { toolKey } = loadVoiceConfig();
  if (!toolKey) {
    return json({ error: 'VOICE_TOOL_KEY is not set on the server' }, 503);
  }
  if (!secretMatches(request.headers.get('x-voice-key'), toolKey)) {
    return json({ error: 'unauthorised' }, 401);
  }

  const orderId = new URL(request.url).searchParams.get('order_id')?.trim();
  if (!orderId) return json({ error: 'order_id is required' }, 400);

  const order = getRepo().getOrder(orderId);
  // Deliberately the same shape as a hit, so an agent reading `found` does not
  // have to handle an error branch mid-sentence.
  if (!order) return json({ found: false, order_id: orderId }, 404);

  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(order.raw_json);
    if (parsed && typeof parsed === 'object') raw = parsed as Record<string, unknown>;
  } catch {
    /* raw_json is advisory here; the core columns carry the call */
  }

  const street = [text(raw['address_house']), text(raw['address_line'])].filter(Boolean).join(', ');
  const address = [street, [order.city, order.state].filter(Boolean).join(', '), text(raw['pincode'])]
    .filter(Boolean)
    .join(', ');
  const cod = (order.payment_mode ?? 'COD').toLowerCase() === 'cod';
  const amount = Math.round(order.total_amount ?? 0);

  return json({
    found: true,
    order_id: order.order_id,
    order_number: order.order_number ?? order.order_id,
    customer_name: order.customer_name,
    item_count: order.item_count ?? 1,
    items: text(raw['products']) ?? `${order.item_count ?? 1} item(s)`,
    amount,
    // Pre-spoken, so the agent is not left to pronounce a bare numeral.
    amount_spoken: `${amount} rupees`,
    payment_mode: cod ? 'cash on delivery' : (order.payment_mode ?? '').toLowerCase(),
    city: order.city,
    address: address || null,
    shopdeck_status: order.status,
    attempts_so_far: getCallsRepo().countAttempts(order.order_id),
    // Lets the agent end the call politely instead of re-confirming an order a
    // human already settled between the dial and the pickup.
    already_decided: order.confirmation_status !== 'pending',
    confirmation_status: order.confirmation_status,
  });
}
