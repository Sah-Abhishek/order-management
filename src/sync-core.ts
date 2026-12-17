/**
 * The sync itself, with no CLI around it.
 *
 * Split out from sync.ts so the dashboard's "Sync now" button and the scheduled
 * job run exactly the same code - importing sync.ts would run its main().
 */
import { loadConfig, loadDbConfig, type ShopDeckConfig } from './config';
import { today } from './dates';
import { silentLogger, type Logger } from './shopdeck-client';
import { createOrderSource, type OrderSource } from './order-source';
import { mapOrder } from './db/order-mapper';
import type { OrdersRepo } from './db/orders-repo';

export interface SyncOutcome {
  ok: boolean;
  seen: number;
  inserted: number;
  updated: number;
  skipped: number;
  durationMs: number;
  mode: 'live' | 'mock';
  warnings: string[];
  error?: string;
}

/**
 * One sync pass. Exported so the dashboard's "Sync now" button runs exactly the
 * same code path as the scheduled job.
 */
export async function syncOnce(
  repo: OrdersRepo,
  source: OrderSource,
  date: string,
  log: Logger,
): Promise<SyncOutcome> {
  const started = Date.now();
  const runId = repo.startSyncRun(source.mode);

  try {
    const fetched = await source.fetchOrders(date);
    let inserted = 0;
    let updated = 0;
    let skipped = 0;

    repo.transaction(() => {
      const syncedAt = new Date().toISOString();
      for (const order of fetched.orders) {
        const mapped = mapOrder(order, fetched.toolsUsed.join('+') || source.mode);
        if (!mapped) {
          skipped += 1;
          continue;
        }
        if (repo.upsert(mapped, syncedAt) === 'inserted') inserted += 1;
        else updated += 1;
      }
    });

    const durationMs = Date.now() - started;
    repo.finishSyncRun(runId, { ok: true, seen: fetched.orders.length, inserted, updated, durationMs });

    if (skipped > 0) {
      fetched.warnings.push(`${skipped} payload(s) had no recognisable order id and were skipped.`);
    }
    for (const warning of fetched.warnings) log('warn', warning);
    log(
      'info',
      `Sync ok: ${fetched.orders.length} order(s) seen, ${inserted} new, ${updated} updated, ` +
        `${fetched.detailsFetched} detail call(s), ${durationMs}ms`,
    );

    return {
      ok: true,
      seen: fetched.orders.length,
      inserted,
      updated,
      skipped,
      durationMs,
      mode: source.mode,
      warnings: fetched.warnings,
    };
  } catch (error) {
    const durationMs = Date.now() - started;
    const message = error instanceof Error ? error.message : String(error);
    repo.finishSyncRun(runId, {
      ok: false,
      seen: 0,
      inserted: 0,
      updated: 0,
      durationMs,
      error: message,
    });
    log('error', `Sync failed after ${durationMs}ms: ${message}`);
    return {
      ok: false,
      seen: 0,
      inserted: 0,
      updated: 0,
      skipped: 0,
      durationMs,
      mode: source.mode,
      warnings: [],
      error: message,
    };
  }
}

/**
 * In mock mode there is no MCP URL to validate, so fall back to a config that
 * only carries the database and interval settings.
 */
export function loadSyncConfig(): ShopDeckConfig {
  if (loadDbConfig().useMock) {
    return loadConfig({
      url: 'http://mock.invalid/mcp',
      authMode: 'none',
      useMock: true,
    });
  }
  return loadConfig();
}

/**
 * One sync pass that owns its own connection: used by the dashboard, where
 * there is no long-lived source to reuse.
 */
export async function runSyncNow(
  repo: OrdersRepo,
  date = today(),
  log: Logger = silentLogger,
): Promise<SyncOutcome> {
  let source: OrderSource | undefined;
  let mode: 'live' | 'mock' = 'live';
  try {
    // Loading config can throw too (no .env yet), so it belongs inside the try:
    // the caller gets a reportable failure rather than an unhandled 500.
    const config = loadSyncConfig();
    mode = config.useMock ? 'mock' : 'live';
    source = await createOrderSource(config, log);
    return await syncOnce(repo, source, date, log);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log('error', `Sync could not start: ${message}`);
    return {
      ok: false,
      seen: 0,
      inserted: 0,
      updated: 0,
      skipped: 0,
      durationMs: 0,
      mode,
      warnings: [],
      error: message,
    };
  } finally {
    await source?.close().catch(() => {});
  }
}
