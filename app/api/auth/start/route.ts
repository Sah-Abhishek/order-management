/**
 * Sends the seller to ShopDeck to approve the connection.
 *
 * A GET, so it can be a plain link: no JavaScript needed to start the flow.
 */
import { NextResponse } from 'next/server';

import { beginAuth } from '../../../../src/auth-flow';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<NextResponse> {
  const origin = new URL(request.url).origin;
  try {
    const authorizationUrl = await beginAuth(origin);
    if (!authorizationUrl) {
      return NextResponse.redirect(new URL('/?connected=already', origin));
    }
    return NextResponse.redirect(authorizationUrl);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.redirect(
      new URL(`/?auth_error=${encodeURIComponent(message)}`, origin),
    );
  }
}
