/**
 * Placing an outbound call through Sarvam.
 *
 *   POST /api/outbounds/v1/orgs/{org}/workspaces/{ws}/outbounds
 *
 * One call, one attempt_id back. Sarvam dials immediately on receiving the
 * request - there is no "send at" - so any calling-hours policy has to be
 * enforced here, before the request goes out. See callingHours().
 *
 * The agent_variables we send are the contract with the agent, and order_id is
 * the load-bearing one: it is what comes back on the webhook and what ties the
 * attempt to a row. Never rely on the phone number for that - one customer
 * with two orders on the same day is ordinary in D2C.
 */
import type { OutboundConfig } from './config';
import type { OrderRow } from './db/orders-repo';

export class SarvamError extends Error {
  override name = 'SarvamError';
  constructor(
    message: string,
    readonly status?: number,
    readonly body?: string,
  ) {
    super(message);
  }
}

/** India's commercial-calling window, in the seller's timezone. */
export const CALL_WINDOW = { startHour: 9, endHour: 21 } as const;

export function callingHours(now = new Date()): { allowed: boolean; istHour: number } {
  const istHour = Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      hour: 'numeric',
      hour12: false,
    }).format(now),
  );
  return {
    allowed: istHour >= CALL_WINDOW.startHour && istHour < CALL_WINDOW.endHour,
    istHour,
  };
}

/**
 * ShopDeck stores phone numbers inconsistently; Sarvam wants E.164.
 * Returns null rather than guessing when the digits make no sense.
 */
export function toE164(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  // A leading 0 is the domestic STD prefix, not part of the number. ShopDeck
  // stores both forms, so 09876543210 and 9876543210 are the same subscriber.
  const national = digits.length === 11 && digits.startsWith('0') ? digits.slice(1) : digits;
  if (national.length === 10 && /^[6-9]/.test(national)) return `+91${national}`;
  if (national.length === 12 && national.startsWith('91')) return `+${national}`;
  if (national.length === 13 && national.startsWith('091')) return `+${national.slice(1)}`;
  return null;
}

/** What the agent is given to work with. Keep the names stable: the agent's instructions reference them. */
export function callVariables(order: OrderRow): Record<string, string> {
  let products = '';
  try {
    const raw: unknown = JSON.parse(order.raw_json);
    if (raw && typeof raw === 'object') {
      const value = (raw as Record<string, unknown>)['products'];
      if (typeof value === 'string') products = value;
    }
  } catch {
    /* advisory only */
  }
  const cod = (order.payment_mode ?? 'COD').toLowerCase() === 'cod';
  return {
    order_id: order.order_id,
    order_number: order.order_number ?? order.order_id,
    customer_name: order.customer_name ?? 'Customer',
    items: products || `${order.item_count ?? 1} item`,
    item_count: String(order.item_count ?? 1),
    amount: String(Math.round(order.total_amount ?? 0)),
    payment_mode: cod ? 'cash on delivery' : (order.payment_mode ?? ''),
    city: order.city ?? '',
  };
}

export interface PlaceCallOptions {
  phone: string;
  variables: Record<string, string>;
  timeoutMs?: number;
}

export function outboundUrl(config: OutboundConfig): string {
  return (
    'https://apps.sarvam.ai/api/outbounds/v1' +
    `/orgs/${encodeURIComponent(config.orgId)}` +
    `/workspaces/${encodeURIComponent(config.workspaceId)}/outbounds`
  );
}

export function outboundBody(
  config: OutboundConfig,
  { phone, variables }: Pick<PlaceCallOptions, 'phone' | 'variables'>,
): Record<string, unknown> {
  return {
    app_config: {
      app_id: config.appId,
      app_version: config.appVersion,
      connection_config: {
        connection_id: config.connectionId,
        agent_phone_number: config.agentPhoneNumber,
      },
    },
    user_config: {
      user_phone_number: phone,
      agent_variables: variables,
    },
  };
}

/** Places one call. Returns Sarvam's attempt_id. */
export async function placeCall(
  config: OutboundConfig,
  options: PlaceCallOptions,
): Promise<{ attemptId: string; raw: unknown }> {
  const response = await fetch(outboundUrl(config), {
    method: 'POST',
    headers: {
      'X-API-Key': config.apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(outboundBody(config, options)),
    signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
  });

  const text = await response.text();
  if (!response.ok) {
    // The key is in a header, never in the body, so echoing the body is safe.
    throw new SarvamError(
      `Sarvam refused the call (HTTP ${response.status})`,
      response.status,
      text.slice(0, 2000),
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new SarvamError('Sarvam returned a non-JSON body', response.status, text.slice(0, 500));
  }

  const attemptId =
    parsed && typeof parsed === 'object'
      ? ((parsed as Record<string, unknown>)['attempt_id'] as string | undefined)
      : undefined;
  if (!attemptId) {
    throw new SarvamError('Sarvam accepted the call but returned no attempt_id', response.status);
  }

  return { attemptId, raw: parsed };
}
