/**
 * Pulls today's orders from ShopDeck into SQLite.
 *
 *   npm run sync                 # one pass, then exit
 *   npm run sync:watch           # every SYNC_INTERVAL_SECONDS (default 300)
 *   npm run sync -- --date=2026-12-14
 *
 * With USE_MOCK=1 it replays discovery/samples instead of connecting, so the
 * dashboard can be demoed with no credentials.
 *
 * Confirmation columns (call_attempts, notes, confirmation_status, ...) are
 * never touched here: see OrdersRepo.upsert.
 */
import process from 'node:process';

import { today } from './dates';

import { ConfigError, type ShopDeckConfig } from './config';
import { consoleLogger, ShopDeckError } from './shopdeck-client';
import { createOrderSource, type OrderSource } from './order-source';
import { OrdersRepo } from './db/orders-repo';
import { openDb } from './db/schema';
import { loadSyncConfig, syncOnce, type SyncOutcome } from './sync-core';

interface Options {
  watch: boolean;
  date: string;
  quiet: boolean;
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    watch: false,
    date: today(),
    quiet: false,
  };
  for (const arg of argv) {
    if (arg === '--watch') options.watch = true;
    else if (arg === '--once') options.watch = false;
    else if (arg === '--quiet') options.quiet = true;
    else if (arg.startsWith('--date=')) options.date = arg.slice(7);
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write('Usage: npm run sync -- [--watch] [--date=YYYY-MM-DD] [--quiet]\n');
      process.exit(0);
    } else throw new Error(`Unknown argument: ${arg}. Try --help.`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(options.date)) {
    throw new Error(`--date must be YYYY-MM-DD, got ${options.date}`);
  }
  return options;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const log = options.quiet ? () => {} : consoleLogger;
  const config: ShopDeckConfig = loadSyncConfig();

  const db = openDb(config.dbPath);
  const repo = new OrdersRepo(db);
  log('info', `Database: ${config.dbPath}`);
  log('info', config.useMock ? 'Source: MOCK (discovery/samples)' : `Source: ${config.url}`);

  let source: OrderSource | undefined;
  let stopping = false;

  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    log('info', 'Stopping after the current pass');
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  const runPass = async (): Promise<SyncOutcome> => {
    // Recreate the source after a failure, so a dropped connection recovers.
    source ??= await createOrderSource(config, log);
    const outcome = await syncOnce(repo, source, options.date, log);
    if (!outcome.ok) {
      await source.close().catch(() => {});
      source = undefined;
    }
    return outcome;
  };

  try {
    const first = await runPass();

    if (!options.watch) {
      process.stdout.write(
        `\nSync ${first.ok ? 'complete' : 'FAILED'} (${first.mode}).\n` +
          `  Orders seen: ${first.seen}\n` +
          `  New:         ${first.inserted}\n` +
          `  Updated:     ${first.updated}\n` +
          `  Database:    ${config.dbPath}\n` +
          (first.error ? `  Error:       ${first.error}\n` : ''),
      );
      process.exitCode = first.ok ? 0 : 1;
      return;
    }

    const intervalMs = config.syncIntervalSeconds * 1000;
    log('info', `Watching: next pass in ${config.syncIntervalSeconds}s. Ctrl+C to stop.`);

    while (!stopping) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, intervalMs);
        const cancel = () => {
          clearTimeout(timer);
          resolve();
        };
        process.once('SIGINT', cancel);
        process.once('SIGTERM', cancel);
      });
      if (stopping) break;
      await runPass();
    }
  } finally {
    await source?.close().catch(() => {});
    db.close();
    log('info', 'Stopped');
  }
}


main().catch((error: unknown) => {
  if (error instanceof ConfigError) {
    process.stderr.write(`\nConfiguration problem:\n  ${error.message}\n\n`);
    process.exit(1);
  }
  if (error instanceof ShopDeckError) {
    process.stderr.write(`\n${error.name}: ${error.message}\n`);
    if (error.hint) process.stderr.write(`\nWhat to try:\n  ${error.hint}\n`);
    process.stderr.write('\n');
    process.exit(1);
  }
  process.stderr.write(`\nSync failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exit(1);
});
