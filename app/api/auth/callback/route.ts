/**
 * Where ShopDeck sends the browser back after the seller approves.
 *
 * Swaps the authorization code for a token, stores it, and returns the seller
 * to the dashboard. Errors come back as a message on the dashboard rather than
 * a stack trace in the browser.
 */
import { NextResponse } from 'next/server';

import { completeAuth } from '../../../../src/auth-flow';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<NextResponse> {
  const url = new URL(request.url);
  const origin = url.origin;
  const fail = (message: string): NextResponse =>
    NextResponse.redirect(new URL(`/?auth_error=${encodeURIComponent(message)}`, origin));

  const refused = url.searchParams.get('error');
  if (refused) {
    const description = url.searchParams.get('error_description');
    return fail(`ShopDeck refused the connection: ${refused}${description ? ` — ${description}` : ''}`);
  }

  const code = url.searchParams.get('code');
  if (!code) return fail('ShopDeck redirected back without an authorisation code.');

  try {
    await completeAuth(origin, code, url.searchParams.get('state'));
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }

  return NextResponse.redirect(new URL('/?connected=1', origin));
}
