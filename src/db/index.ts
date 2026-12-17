/**
 * One shared database handle.
 *
 * Next.js reloads modules on every edit in development, which would otherwise
 * open a new SQLite connection each time, so the handle is cached on
 * globalThis. This deliberately does not call loadConfig(): the dashboard reads
 * only SQLite and must start even when no ShopDeck credentials are configured.
 */
import type { DatabaseSync } from 'node:sqlite';
import { loadDbConfig } from '../config';
import { CallsRepo } from './calls-repo';
import { OrdersRepo } from './orders-repo';
import { WhatsAppRepo } from './whatsapp-repo';
import { openDb } from './schema';

const cache = globalThis as typeof globalThis & {
  __shopdeckDb?: DatabaseSync;
  __shopdeckRepo?: OrdersRepo;
  __shopdeckCalls?: CallsRepo;
  __shopdeckWhatsApp?: WhatsAppRepo;
};

function handle(): DatabaseSync {
  if (!cache.__shopdeckDb) {
    const { dbPath } = loadDbConfig();
    cache.__shopdeckDb = openDb(dbPath);
  }
  return cache.__shopdeckDb;
}

export function getRepo(): OrdersRepo {
  if (!cache.__shopdeckRepo) cache.__shopdeckRepo = new OrdersRepo(handle());
  return cache.__shopdeckRepo;
}

/** The voice call log. Shares one connection with getRepo(). */
export function getCallsRepo(): CallsRepo {
  if (!cache.__shopdeckCalls) cache.__shopdeckCalls = new CallsRepo(handle());
  return cache.__shopdeckCalls;
}

/** The WhatsApp send log. Shares one connection with getRepo(). */
export function getWhatsAppRepo(): WhatsAppRepo {
  if (!cache.__shopdeckWhatsApp) cache.__shopdeckWhatsApp = new WhatsAppRepo(handle());
  return cache.__shopdeckWhatsApp;
}

export { CallsRepo } from './calls-repo';
export type { CallAttemptRow, RecordResult } from './calls-repo';
export { OrdersRepo } from './orders-repo';
export type { ConfirmationPatch, OrderFilters, OrderRow, Stats, SyncRun } from './orders-repo';
export { WhatsAppRepo } from './whatsapp-repo';
export type { WhatsAppSendRow } from './whatsapp-repo';
