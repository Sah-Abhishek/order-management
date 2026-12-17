/**
 * Phase 1 discovery: find out exactly what ShopDeck's MCP server exposes.
 *
 *   npm run discover            # against the live server in .env
 *   npm run discover:mock       # against the local fake, no credentials needed
 *
 * Safety rule, enforced in assertReadOnly(): a tool is called only when it is
 * positively known to be read-only. Anything that creates, updates, cancels,
 * deletes or sends is listed in the report and never invoked - and so is
 * anything this script cannot confidently classify.
 *
 * Everything written to disk passes through maskDeep() first.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import path from 'node:path';
import process from 'node:process';

import { today } from './dates';

import { ConfigError, describeConfig, loadConfig, type ShopDeckConfig } from './config';
import {
  ShopDeckClient,
  ShopDeckError,
  classifyFailure,
  consoleLogger,
  extractPayload,
  silentLogger,
  textOf,
  type FailureKind,
} from './shopdeck-client';
import { MASK_NOTICE, maskDeep, type MaskedPath } from './masking';
import {
  renderReport,
  type ClassifiedTool,
  type DiscoveryResult,
  type FieldInfo,
  type ProbeNote,
  type SampleRecord,
} from './report';

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

interface Options {
  mock: boolean;
  outDir: string;
  limit: number;
  date: string;
  probe: boolean;
  quiet: boolean;
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    // Deliberately NOT driven by USE_MOCK: that switch is for sync and the
    // dashboard. Discovering the fake has to be an explicit choice, or setting
    // real credentials and running `npm run discover` would quietly re-report
    // the fake's invented fields.
    mock: false,
    outDir: 'discovery',
    limit: 5,
    date: today(),
    probe: true,
    quiet: false,
  };
  for (const arg of argv) {
    if (arg === '--mock') options.mock = true;
    else if (arg === '--no-probe') options.probe = false;
    else if (arg === '--quiet') options.quiet = true;
    else if (arg.startsWith('--out=')) options.outDir = arg.slice(6);
    else if (arg.startsWith('--limit=')) options.limit = Number(arg.slice(8));
    else if (arg.startsWith('--date=')) options.date = arg.slice(7);
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write(
        'Usage: npm run discover -- [--mock] [--out=DIR] [--limit=N] [--date=YYYY-MM-DD] [--no-probe] [--quiet]\n',
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}. Try --help.`);
    }
  }
  if (!Number.isInteger(options.limit) || options.limit < 1) {
    throw new Error(`--limit must be a positive integer, got ${options.limit}`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(options.date)) {
    throw new Error(`--date must be YYYY-MM-DD, got ${options.date}`);
  }
  return options;
}

import {
  ID_ARG,
  DATE_ARG,
  LIMIT_ARG,
  assertReadOnly,
  classifyTool,
  findCursorValue,
  findOrderArray,
  findOrderObject,
  findPaginationHints,
  harvestOrderIds,
  isSingleOrderPayload,
  payloadKindOf,
  pickOrderTools,
  synthesiseArgs,
} from './tool-discovery';

// ---------------------------------------------------------------------------
// Field inventory
// ---------------------------------------------------------------------------

function typeName(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function exampleOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `[${value.length} item${value.length === 1 ? '' : 's'}]`;
  if (typeof value === 'object') return '{object}';
  return String(value);
}

/**
 * Flattens one or more order objects into a single field inventory, unioning
 * nullability across them so "sometimes null" is visible.
 */
function buildFieldInventory(orders: unknown[], maskedPaths: MaskedPath[]): FieldInfo[] {
  const byPath = new Map<string, FieldInfo>();
  const maskedByLeaf = new Map<string, MaskedPath['category']>();
  for (const masked of maskedPaths) {
    // `$.orders[0].customer.customer_phone` -> `customer.customer_phone`
    const normalised = masked.path.replace(/^\$\.?/, '').replace(/^[^.]*\[\d+\]\.?/, '').replace(/\[\d+\]/g, '[]');
    maskedByLeaf.set(normalised, masked.category);
  }

  const walk = (node: unknown, prefix: string): void => {
    if (node === null || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      const fieldPath = prefix ? `${prefix}.${key}` : key;
      const existing = byPath.get(fieldPath);
      const type = typeName(value);

      if (existing) {
        if (value === null) existing.nullable = true;
        else if (existing.type === 'null') {
          existing.type = type;
          existing.example = exampleOf(value);
        }
      } else {
        byPath.set(fieldPath, {
          path: fieldPath,
          type,
          example: exampleOf(value),
          nullable: value === null,
          ...(maskedByLeaf.has(fieldPath) ? { masked: maskedByLeaf.get(fieldPath)! } : {}),
        });
      }

      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        walk(value, fieldPath);
      } else if (Array.isArray(value) && value.length > 0 && typeof value[0] === 'object') {
        walk(value[0], `${fieldPath}[]`);
      }
    }
  };

  for (const order of orders) walk(order, '');
  return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
}

// ---------------------------------------------------------------------------
// Mock server lifecycle
// ---------------------------------------------------------------------------

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => (port ? resolve(port) : reject(new Error('could not find a free port'))));
    });
  });
}

async function startMockServer(port: number): Promise<ChildProcess> {
  const child = spawn(
    process.execPath,
    [path.join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/mock/mock-shopdeck-server.ts'],
    {
      cwd: process.cwd(),
      env: { ...process.env, MOCK_PORT: String(port), MOCK_TOKEN: 'mock-token' },
      stdio: ['ignore', 'inherit', 'pipe'],
    },
  );

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('mock server did not become ready within 20s')), 20_000);
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      process.stderr.write(text);
      if (text.includes('[mock] ready')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`mock server exited early with code ${code ?? 'null'}`));
    });
  });

  return child;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const log = options.quiet ? silentLogger : consoleLogger;
  const warnings: string[] = [];
  const startedAt = new Date().toISOString();
  const started = Date.now();

  let mockChild: ChildProcess | undefined;
  let config: ShopDeckConfig;

  if (!options.mock && process.env['USE_MOCK'] === '1') {
    log(
      'info',
      'USE_MOCK=1 is set, but discovery always talks to the real server. ' +
        'Use `npm run discover:mock` for the local fake.',
    );
  }

  if (options.mock) {
    const port = await freePort();
    log('info', `Mock mode: starting the simulated ShopDeck server on port ${port}`);
    mockChild = await startMockServer(port);
    config = loadConfig({
      url: `http://127.0.0.1:${port}/mcp`,
      authMode: 'bearer',
      token: 'mock-token',
      transport: 'auto',
      extraHeaders: {},
    });
    warnings.push(
      'This run used the LOCAL MOCK server. Tool names and fields are invented, not ShopDeck’s.',
    );
  } else {
    config = loadConfig();
  }

  const client = new ShopDeckClient(config, { logger: log });
  const samples: SampleRecord[] = [];
  const paginationNotes: ProbeNote[] = [];
  const dateFilterNotes: ProbeNote[] = [];
  const errorNotes: ProbeNote[] = [];
  const maskedCounts: Record<string, number> = {};
  const allMaskedPaths: MaskedPath[] = [];

  const samplesDir = path.join(options.outDir, 'samples');

  const countMasked = (paths: MaskedPath[]): void => {
    for (const entry of paths) {
      maskedCounts[entry.category] = (maskedCounts[entry.category] ?? 0) + 1;
      allMaskedPaths.push(entry);
    }
  };

  try {
    const connection = await client.connect();

    // -- catalogue --------------------------------------------------------
    log('info', 'Listing tools, resources and prompts');
    const tools = await client.listTools();
    const resources = await client.listResources();
    const resourceTemplates = await client.listResourceTemplates();
    const prompts = await client.listPrompts();
    const classified = tools.map(classifyTool);

    const readOnly = classified.filter((tool) => tool.access === 'read-only');
    log(
      'info',
      `${tools.length} tools: ${readOnly.length} read-only, ` +
        `${classified.filter((t) => t.access === 'write').length} write, ` +
        `${classified.filter((t) => t.access === 'unknown').length} unclassified`,
    );
    for (const tool of classified) {
      if (tool.access !== 'read-only') {
        log('info', `Will NOT call ${tool.name} (${tool.access}: ${tool.basis})`);
      }
    }

    await mkdir(samplesDir, { recursive: true });
    await writeFile(
      path.join(options.outDir, 'catalog.json'),
      `${JSON.stringify(
        {
          _meta: {
            capturedAt: new Date().toISOString(),
            mode: options.mock ? 'mock' : 'live',
            endpoint: connection.url,
            transport: connection.transport,
            note: 'Schemas only - no customer data passes through this file.',
          },
          serverInfo: connection.serverInfo,
          capabilities: connection.capabilities,
          instructions: connection.instructions,
          tools,
          resources,
          resourceTemplates,
          prompts,
        },
        null,
        2,
      )}\n`,
      'utf8',
    );

    // -- calling read-only tools -------------------------------------------
    const harvested: { orderId?: string; query?: string } = {};
    const payloads = new Map<string, unknown>();

    const callAndSave = async (tool: ClassifiedTool, args: Record<string, unknown>, suffix = ''): Promise<void> => {
      assertReadOnly(tool);
      const label = `${tool.name}${suffix}`;
      log('info', `Calling ${label} ${JSON.stringify(args)}`);

      try {
        const result = await client.callTool(tool.name, args, { raiseOnError: false });
        const isError = result.isError === true;
        const payload = extractPayload(result);
        const kind = payloadKindOf(result);

        const maskedPayload = maskDeep(payload);
        const maskedResult = maskDeep(result as unknown);
        countMasked(maskedPayload.maskedPaths);

        const fileName = `${label.replace(/[^a-zA-Z0-9._-]/g, '_')}.json`;
        const filePath = path.join(samplesDir, fileName);
        await writeFile(
          filePath,
          `${JSON.stringify(
            {
              _meta: {
                tool: tool.name,
                arguments: args,
                capturedAt: new Date().toISOString(),
                mode: options.mock ? 'mock' : 'live',
                transport: connection.transport,
                isError,
                payloadKind: kind,
                maskNotice: MASK_NOTICE,
                maskedPaths: maskedPayload.maskedPaths,
              },
              payload: maskedPayload.value,
              rawResult: maskedResult.value,
            },
            null,
            2,
          )}\n`,
          'utf8',
        );

        // A single order's own `items` array is not a collection of orders.
        const array = isSingleOrderPayload(payload) ? undefined : findOrderArray(payload);
        const record: SampleRecord = {
          tool: label,
          args,
          file: path.relative(options.outDir, filePath),
          status: isError ? 'tool-error' : 'ok',
          durationMs: client.callLog.at(-1)?.durationMs ?? 0,
          payloadKind: kind,
          topLevelKeys:
            payload !== null && typeof payload === 'object' && !Array.isArray(payload)
              ? Object.keys(payload as Record<string, unknown>)
              : undefined,
          ...(array ? { itemCount: array.length } : {}),
          ...(isError ? { message: truncateMessage(textOf(result)) } : {}),
        };
        samples.push(record);
        if (!isError) payloads.set(label, payload);

        if (!isError && !harvested.orderId) {
          const ids = harvestOrderIds(payload);
          if (ids[0]) {
            harvested.orderId = ids[0];
            harvested.query = ids[0];
            log('info', `Harvested order id ${ids[0]} for detail lookups`);
          }
        }
        if (isError) {
          errorNotes.push({
            label: `${label} reported a tool error`,
            finding:
              'The server answered HTTP 200 with isError: true and the message in a text block, ' +
              'rather than a JSON-RPC error.',
            evidence: truncateMessage(textOf(result), 400),
          });
        }
      } catch (error) {
        const failure = classifyFailure(error);
        samples.push({
          tool: label,
          args,
          status: 'failed',
          message: `${failure.kind}: ${failure.message}`,
        });
        errorNotes.push({
          label: `${label} failed at the transport or protocol level`,
          finding: `${failure.kind}${failure.status ? ` (HTTP ${failure.status})` : ''}: ${failure.message}`,
        });
        warnings.push(`${label} failed: ${failure.message}`);
      }

      if (config.callDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, config.callDelayMs));
    };

    // Pass 1: everything that needs no harvested id.
    const deferred: ClassifiedTool[] = [];
    for (const tool of readOnly) {
      const plan = synthesiseArgs(tool, options, harvested);
      if (plan.needsId) {
        deferred.push(tool);
        continue;
      }
      if (plan.missing.length) {
        samples.push({
          tool: tool.name,
          args: {},
          status: 'skipped',
          message: `could not safely fill required args: ${plan.missing.join(', ')}`,
        });
        warnings.push(`Skipped ${tool.name}: no safe value for ${plan.missing.join(', ')}`);
        continue;
      }
      await callAndSave(tool, plan.args);
    }

    // Pass 2: detail-style tools, using an id harvested above.
    for (const tool of deferred) {
      const plan = synthesiseArgs(tool, options, harvested);
      if (plan.needsId || plan.missing.length) {
        samples.push({
          tool: tool.name,
          args: {},
          status: 'skipped',
          message: 'needs an id and no order id was found in any list response',
        });
        warnings.push(`Skipped ${tool.name}: no order id was available`);
        continue;
      }
      await callAndSave(tool, plan.args);
    }

    // -- which tools serve which need --------------------------------------
    const picked = pickOrderTools(readOnly);
    const listTool = picked.list;
    const detailTool = picked.detail;
    const orderTools = {
      ...(picked.list ? { list: picked.list.name, today: picked.list.name } : {}),
      ...(picked.detail ? { detail: picked.detail.name } : {}),
      ...(picked.search ? { search: picked.search.name } : {}),
      ...(picked.summary ? { summary: picked.summary.name } : {}),
    };

    // -- probes -------------------------------------------------------------
    if (options.probe && listTool) {
      await probePagination(client, listTool, paginationNotes, warnings, log);
      await probeDateFilter(client, listTool, options, dateFilterNotes, warnings);
    } else if (!listTool) {
      warnings.push('No order list tool was identified, so pagination and date filters were not probed.');
    }

    if (options.probe && detailTool) {
      await probeBadId(client, detailTool, errorNotes);
    }

    // -- field inventory ----------------------------------------------------
    const detailPayload = detailTool ? payloads.get(detailTool.name) : undefined;
    const listPayload = listTool ? payloads.get(listTool.name) : undefined;
    const orderObjects: unknown[] = [];
    let orderFieldSource: string | undefined;

    if (detailPayload !== undefined) {
      const candidate = findOrderObject(detailPayload);
      if (candidate !== null && typeof candidate === 'object') {
        orderObjects.push(candidate);
        orderFieldSource = detailTool?.name;
      }
    }
    if (listPayload !== undefined) {
      const rows = findOrderArray(listPayload) ?? [];
      orderObjects.push(...rows.filter((row) => row !== null && typeof row === 'object'));
      orderFieldSource = orderFieldSource
        ? `${orderFieldSource} + ${listTool?.name ?? ''}`.trim()
        : listTool?.name;
    }

    const maskedOrders = maskDeep(orderObjects);
    const orderFields = buildFieldInventory(maskedOrders.value as unknown[], maskedOrders.maskedPaths);

    // -- latency ------------------------------------------------------------
    const durations = client.callLog.map((record) => record.durationMs);
    const latency = {
      calls: client.callLog.length,
      minMs: durations.length ? Math.min(...durations) : 0,
      maxMs: durations.length ? Math.max(...durations) : 0,
      meanMs: durations.length
        ? Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length)
        : 0,
      sawRateLimit: client.callLog.some((record) => record.failureKind === 'rate-limit'),
      failureKinds: [
        ...new Set(
          client.callLog
            .map((record) => record.failureKind)
            .filter((kind): kind is FailureKind => kind !== undefined),
        ),
      ],
    };
    if (!latency.sawRateLimit) {
      errorNotes.push({
        label: 'Rate limiting',
        finding:
          `No HTTP 429 was seen across ${latency.calls} calls spaced ${config.callDelayMs}ms apart. ` +
          'That is not proof of a generous limit - it only means this run stayed under it.',
      });
    }

    // -- report -------------------------------------------------------------
    const result: DiscoveryResult = {
      mode: options.mock ? 'mock' : 'live',
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      config: describeConfig(config),
      connection,
      tools,
      resources,
      resourceTemplates,
      prompts,
      classified,
      samples,
      orderFields,
      ...(orderFieldSource ? { orderFieldSource } : {}),
      orderTools,
      paginationNotes,
      dateFilterNotes,
      errorNotes,
      latency,
      maskedCounts,
      warnings,
    };

    const reportPath = path.join(options.outDir, 'REPORT.md');
    await writeFile(reportPath, renderReport(result), 'utf8');
    log('info', `Wrote ${reportPath}`);
    log('info', `Wrote ${samples.filter((s) => s.file).length} samples to ${samplesDir}`);

    process.stdout.write(
      `\nDiscovery complete (${options.mock ? 'MOCK' : 'live'}).\n` +
        `  Report:  ${reportPath}\n` +
        `  Samples: ${samplesDir}\n` +
        `  Tools:   ${tools.length} (${readOnly.length} read-only, called ${samples.filter((s) => s.status === 'ok').length})\n` +
        `  Masked:  ${allMaskedPaths.length} PII values\n` +
        (warnings.length ? `  Warnings: ${warnings.length} (see the end of the report)\n` : ''),
    );
  } finally {
    await client.close();
    if (mockChild) {
      mockChild.kill('SIGTERM');
      log('info', 'Stopped the mock server');
    }
  }
}

function truncateMessage(message: string, max = 200): string {
  return message.length <= max ? message : `${message.slice(0, max)}…`;
}

// ---------------------------------------------------------------------------
// Probes
// ---------------------------------------------------------------------------

async function probePagination(
  client: ShopDeckClient,
  listTool: ClassifiedTool,
  notes: ProbeNote[],
  warnings: string[],
  log: (level: 'debug' | 'info' | 'warn' | 'error', message: string) => void,
): Promise<void> {
  assertReadOnly(listTool);
  const limitArg = [...listTool.requiredArgs, ...listTool.optionalArgs].find((arg) => LIMIT_ARG.test(arg));
  if (!limitArg) {
    notes.push({
      label: 'Page size',
      finding: `\`${listTool.name}\` exposes no limit/page-size argument, so page size is server-controlled.`,
    });
    return;
  }

  try {
    const first = await client.callTool(listTool.name, { [limitArg]: 1 }, { raiseOnError: false });
    const payload = extractPayload(first);
    const rows = findOrderArray(payload) ?? [];
    const hints = findPaginationHints(payload);

    notes.push({
      label: `Page size via \`${limitArg}\``,
      finding:
        `Asked for 1 and received ${rows.length}. ` +
        (hints.length
          ? `The payload carries pagination fields: ${hints.map((hint) => `\`${hint.path}\``).join(', ')}.`
          : 'No pagination fields were found in the payload.'),
      evidence: hints.length ? JSON.stringify(Object.fromEntries(hints.map((h) => [h.path, h.value])), null, 2) : undefined,
    });

    const cursor = findCursorValue(payload);
    if (cursor) {
      const cursorArg = [...listTool.requiredArgs, ...listTool.optionalArgs].find((arg) =>
        /cursor|page_?token|next/i.test(arg),
      );
      if (cursorArg) {
        const second = await client.callTool(
          listTool.name,
          { [limitArg]: 1, [cursorArg]: cursor.value },
          { raiseOnError: false },
        );
        const secondRows = findOrderArray(extractPayload(second)) ?? [];
        const firstId = harvestOrderIds(rows)[0];
        const secondId = harvestOrderIds(secondRows)[0];
        notes.push({
          label: 'Cursor paging',
          finding:
            `Passing \`${cursorArg}\` = the returned \`${cursor.key}\` returned ` +
            `${secondRows.length} row(s); first id went from ${firstId ?? 'n/a'} to ${secondId ?? 'n/a'} ` +
            `(${firstId && secondId && firstId !== secondId ? 'the cursor advances correctly' : 'IDS DID NOT CHANGE - check this by hand'}).`,
        });
      } else {
        notes.push({
          label: 'Cursor paging',
          finding: `The response returns \`${cursor.key}\`, but no input argument accepts a cursor. Check the docs for how to pass it.`,
        });
      }
    } else {
      notes.push({
        label: 'Cursor paging',
        finding: 'No cursor value was returned, so paging is probably offset or page-number based.',
      });
    }
  } catch (error) {
    const failure = classifyFailure(error);
    warnings.push(`Pagination probe failed: ${failure.message}`);
    log('warn', `Pagination probe failed: ${failure.message}`);
  }
}

async function probeDateFilter(
  client: ShopDeckClient,
  listTool: ClassifiedTool,
  options: Options,
  notes: ProbeNote[],
  warnings: string[],
): Promise<void> {
  assertReadOnly(listTool);
  const dateArg = [...listTool.requiredArgs, ...listTool.optionalArgs].find((arg) => DATE_ARG.test(arg));
  if (!dateArg) {
    notes.push({
      label: 'Date filtering',
      finding: `\`${listTool.name}\` exposes no date argument - today's orders must be filtered client-side.`,
    });
    return;
  }

  try {
    const unfiltered = await client.callTool(listTool.name, {}, { raiseOnError: false });
    const filtered = await client.callTool(listTool.name, { [dateArg]: options.date }, { raiseOnError: false });
    const unfilteredRows = findOrderArray(extractPayload(unfiltered))?.length ?? 0;
    const filteredRows = findOrderArray(extractPayload(filtered))?.length ?? 0;

    notes.push({
      label: `Date filtering via \`${dateArg}\``,
      finding:
        `No filter returned ${unfilteredRows} row(s); \`${dateArg}=${options.date}\` returned ${filteredRows}. ` +
        (filteredRows === unfilteredRows
          ? 'The counts match, so either every order is from that date or the filter is being ignored - verify in the seller dashboard.'
          : 'The filter changes the result set, so it is applied server-side.'),
    });

    const bad = await client.callTool(listTool.name, { [dateArg]: 'not-a-date' }, { raiseOnError: false });
    notes.push({
      label: 'Invalid date handling',
      finding:
        bad.isError === true
          ? `\`${dateArg}=not-a-date\` is rejected with isError: true.`
          : `\`${dateArg}=not-a-date\` was ACCEPTED without an error - the server does not validate this input.`,
      evidence: truncateMessage(textOf(bad), 300),
    });
  } catch (error) {
    const failure = classifyFailure(error);
    warnings.push(`Date-filter probe failed: ${failure.message}`);
  }
}

async function probeBadId(
  client: ShopDeckClient,
  detailTool: ClassifiedTool,
  notes: ProbeNote[],
): Promise<void> {
  assertReadOnly(detailTool);
  const idArg = detailTool.requiredArgs.find((arg) => ID_ARG.test(arg));
  if (!idArg) return;
  try {
    const result = await client.callTool(
      detailTool.name,
      { [idArg]: 'SD-DOES-NOT-EXIST-0000' },
      { raiseOnError: false },
    );
    notes.push({
      label: `Unknown id passed to \`${detailTool.name}\``,
      finding:
        result.isError === true
          ? 'Returned isError: true with the message in a text block (HTTP 200).'
          : 'Returned a normal result - the caller must check for an empty payload itself.',
      evidence: truncateMessage(textOf(result), 300),
    });
  } catch (error) {
    const failure = classifyFailure(error);
    notes.push({
      label: `Unknown id passed to \`${detailTool.name}\``,
      finding: `Raised a protocol-level error instead: ${failure.kind} - ${failure.message}`,
    });
  }
}

// ---------------------------------------------------------------------------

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
  process.stderr.write(`\nDiscovery failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(1);
});
