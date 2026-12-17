/**
 * Where orders come from: a SQL query against the live ShopDeck MCP server, or
 * the samples saved by discovery when running without a connection.
 *
 * sync.ts does not care which - both satisfy the OrderSource interface, so the
 * dashboard demos identically with or without a live connection.
 */
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

import type { ShopDeckConfig } from './config';
import {
  ShopDeckClient,
  ShopDeckError,
  extractPayload,
  type Logger,
} from './shopdeck-client';
import { findOrderArray, findOrderObject, harvestOrderIds } from './tool-discovery';
import { ORDERS_QUERY, parseQueryResult, tablesIncluded } from './shopdeck-sql';

export interface FetchedOrders {
  orders: unknown[];
  toolsUsed: string[];
  detailsFetched: number;
  warnings: string[];
}

export interface OrderSource {
  readonly mode: 'live' | 'mock';
  /** Orders for one day, as raw payloads. */
  fetchOrders(date: string): Promise<FetchedOrders>;
  close(): Promise<void>;
}

/** Sanity ceiling: more orders than this in a day means something is off. */
const MAX_ORDERS = 500;

// ---------------------------------------------------------------------------
// Live: the real MCP server
// ---------------------------------------------------------------------------

class LiveOrderSource implements OrderSource {
  readonly mode = 'live' as const;

  constructor(
    private readonly client: ShopDeckClient,
    private readonly log: Logger,
  ) {}

  /**
   * One SELECT, one row per order. There is no second "details" call to make:
   * the query already asks for every column the dashboard shows, which is both
   * simpler and cheaper than the paginate-then-enrich dance a REST API needs.
   */
  async fetchOrders(date: string): Promise<FetchedOrders> {
    const warnings: string[] = [];

    const response = await this.client.callTool('query_data', {
      query: ORDERS_QUERY,
      tables_included: tablesIncluded(date),
    });

    // callTool hands back the raw MCP result; the JSON lives in its text block.
    const result = parseQueryResult(extractPayload(response));

    if (result.scanCost) {
      const { scanned, remaining } = result.scanCost;
      this.log(
        'info',
        `Scanned ${scanned ?? 'an unreported amount'}` +
          (remaining ? `, ${remaining} of today's budget left` : ''),
      );
    }

    if (result.rows.length >= MAX_ORDERS) {
      warnings.push(
        `${result.rows.length} orders in one day is unusually many; check the date range if this looks wrong.`,
      );
    }

    return {
      orders: result.rows,
      toolsUsed: ['query_data'],
      detailsFetched: 0,
      warnings,
    };
  }

  async close(): Promise<void> {
    await this.client.close();
  }
}

// ---------------------------------------------------------------------------
// Mock: the samples saved by discovery
// ---------------------------------------------------------------------------

interface SampleFile {
  _meta?: { tool?: string; mode?: string };
  payload?: unknown;
}

class MockOrderSource implements OrderSource {
  readonly mode = 'mock' as const;

  constructor(
    private readonly samplesDir: string,
    private readonly log: Logger,
  ) {}

  async fetchOrders(date: string): Promise<FetchedOrders> {
    const warnings = [
      'MOCK MODE: these orders come from discovery/mock/samples, captured against the local fake ' +
        'ShopDeck server. Customer data is already masked.',
    ];
    const toolsUsed: string[] = [];

    let files: string[];
    try {
      files = (await readdir(this.samplesDir)).filter((name) => name.endsWith('.json'));
    } catch {
      throw new ShopDeckError(`No samples found in ${this.samplesDir}.`, {
        hint: 'Run `npm run discover:mock` first, which writes the samples this mode replays.',
      });
    }

    const merged = new Map<string, unknown>();
    let detailsFetched = 0;

    // List samples first, then detail samples, so fuller records win.
    const ordered = [...files].sort((a, b) => Number(a.includes('detail')) - Number(b.includes('detail')));

    for (const name of ordered) {
      const parsed = JSON.parse(await readFile(join(this.samplesDir, name), 'utf8')) as SampleFile;
      const payload = parsed.payload;
      if (payload === undefined) continue;
      const tool = parsed._meta?.tool ?? name.replace(/\.json$/, '');

      const single = name.includes('detail') ? findOrderObject(payload) : undefined;
      const batch = single ? [single] : (findOrderArray(payload) ?? []);
      let added = 0;

      for (const row of batch) {
        if (row === null || typeof row !== 'object') continue;
        const id = harvestOrderIds(row)[0];
        if (!id) continue;
        merged.set(id, row);
        added += 1;
        if (single) detailsFetched += 1;
      }
      if (added > 0) toolsUsed.push(tool);
    }

    const orders = shiftToDate([...merged.values()], date);
    this.log('info', `Mock source replayed ${orders.length} order(s) from ${this.samplesDir}`);
    return { orders, toolsUsed, detailsFetched, warnings };
  }

  async close(): Promise<void> {
    /* nothing to close */
  }
}

/**
 * Moves sample timestamps onto `date`, keeping the spacing between orders.
 *
 * Without this the demo looks empty the day after discovery ran, because every
 * "orders today" count would be zero. Mock mode only - the dashboard shows a
 * MOCK DATA banner whenever it is on.
 */
function shiftToDate(orders: unknown[], date: string): unknown[] {
  const DATE_KEYS = /^(created_at|createdAt|order_?date|placed_at|updated_at|updatedAt)$/i;
  const stamps: number[] = [];

  const collect = (node: unknown): void => {
    if (node === null || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (DATE_KEYS.test(key) && typeof value === 'string') {
        const time = new Date(value).getTime();
        if (!Number.isNaN(time)) stamps.push(time);
      } else if (typeof value === 'object') collect(value);
    }
  };
  orders.forEach(collect);
  if (stamps.length === 0) return orders;

  // Anchor the newest sample to late morning on the requested day.
  const newest = Math.max(...stamps);
  const anchor = new Date(`${date}T11:30:00.000Z`).getTime();
  if (Number.isNaN(anchor)) return orders;
  const delta = anchor - newest;

  const shift = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(shift);
    if (node === null || typeof node !== 'object') return node;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (DATE_KEYS.test(key) && typeof value === 'string') {
        const time = new Date(value).getTime();
        out[key] = Number.isNaN(time) ? value : new Date(time + delta).toISOString();
      } else {
        out[key] = shift(value);
      }
    }
    return out;
  };

  return orders.map(shift);
}

// ---------------------------------------------------------------------------

export async function createOrderSource(
  config: ShopDeckConfig,
  logger: Logger,
  options: { samplesDir?: string } = {},
): Promise<OrderSource> {
  if (config.useMock) {
    // discovery/mock/samples holds the fake server's fixtures. The older
    // discovery/samples path is still honoured so an existing checkout that has
    // not re-run discovery keeps working.
    const dir =
      options.samplesDir ??
      (existsSync(join('discovery', 'mock', 'samples'))
        ? join('discovery', 'mock', 'samples')
        : join('discovery', 'samples'));
    return new MockOrderSource(dir, logger);
  }
  const client = new ShopDeckClient(config, { logger });
  await client.connect();
  return new LiveOrderSource(client, logger);
}
