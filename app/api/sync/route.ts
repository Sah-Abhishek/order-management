/**
 * POST /api/sync - run one sync pass.
 *
 * The dashboard button uses the server action instead; this exists so an
 * external scheduler (cron, systemd timer, a container) can trigger a sync
 * without running the watch loop:
 *
 *   curl -X POST http://127.0.0.1:3000/api/sync
 */
import { NextResponse } from 'next/server';

import { getRepo } from '../../../src/db/index';
import { runSyncNow } from '../../../src/sync-core';
import { today } from '../../../src/dates';

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<NextResponse> {
  const url = new URL(request.url);
  const date = url.searchParams.get('date') ?? today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json({ error: 'date must be YYYY-MM-DD' }, { status: 400 });
  }

  const outcome = await runSyncNow(getRepo(), date);
  return NextResponse.json(outcome, { status: outcome.ok ? 200 : 502 });
}

export function GET(): NextResponse {
  return NextResponse.json({ error: 'use POST to trigger a sync' }, { status: 405 });
}
