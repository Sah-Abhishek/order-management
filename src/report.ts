/**
 * Turns a discovery run into discovery/REPORT.md.
 *
 * The report is the Phase 1 deliverable: it has to be readable by a person
 * deciding on a database schema, so every section states what was observed
 * rather than what the code assumes.
 */
import type { Tool, Prompt, Resource, ResourceTemplate } from '@modelcontextprotocol/sdk/types.js';
import type { ConnectionInfo, FailureKind } from './shopdeck-client';
import type { PiiCategory } from './masking';

// ---------------------------------------------------------------------------
// Types shared with discover.ts
// ---------------------------------------------------------------------------

export type ToolAccess = 'read-only' | 'write' | 'unknown';

export interface ClassifiedTool {
  name: string;
  title?: string;
  description?: string;
  access: ToolAccess;
  /** Why it was classified that way - annotations beat name heuristics. */
  basis: string;
  destructive: boolean;
  inputSchema: unknown;
  outputSchema?: unknown;
  requiredArgs: string[];
  optionalArgs: string[];
}

export interface SampleRecord {
  tool: string;
  args: Record<string, unknown>;
  /** Path relative to the discovery directory, or undefined if not saved. */
  file?: string;
  status: 'ok' | 'tool-error' | 'failed' | 'skipped';
  durationMs?: number;
  payloadKind?: 'structuredContent' | 'json-text' | 'text' | 'empty';
  topLevelKeys?: string[];
  itemCount?: number;
  message?: string;
}

export interface FieldInfo {
  path: string;
  type: string;
  example: string;
  nullable: boolean;
  masked?: PiiCategory;
}

export interface ProbeNote {
  label: string;
  finding: string;
  evidence?: string;
}

export interface LatencyStats {
  calls: number;
  minMs: number;
  maxMs: number;
  meanMs: number;
  sawRateLimit: boolean;
  failureKinds: FailureKind[];
}

export interface DiscoveryResult {
  mode: 'live' | 'mock';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  /** Secret-free description of the configuration used. */
  config: Record<string, string>;
  connection: ConnectionInfo;
  tools: Tool[];
  resources: Resource[];
  resourceTemplates: ResourceTemplate[];
  prompts: Prompt[];
  classified: ClassifiedTool[];
  samples: SampleRecord[];
  orderFields: FieldInfo[];
  orderFieldSource?: string;
  orderTools: { list?: string; today?: string; detail?: string; search?: string; summary?: string };
  paginationNotes: ProbeNote[];
  dateFilterNotes: ProbeNote[];
  errorNotes: ProbeNote[];
  latency: LatencyStats;
  maskedCounts: Record<string, number>;
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Rendering helpers
// ---------------------------------------------------------------------------

const esc = (value: string) => value.replace(/\|/g, '\\|').replace(/\n+/g, ' ').trim();

function table(headers: string[], rows: string[][]): string {
  if (rows.length === 0) return '_None._\n';
  const head = `| ${headers.join(' | ')} |`;
  const rule = `| ${headers.map(() => '---').join(' | ')} |`;
  const body = rows.map((row) => `| ${row.map(esc).join(' | ')} |`).join('\n');
  return `${head}\n${rule}\n${body}\n`;
}

function codeBlock(value: unknown, language = 'json'): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return `\`\`\`${language}\n${text}\n\`\`\`\n`;
}

function truncate(value: string, max = 70): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

/** Collapses a JSON Schema into "name: type - description" lines. */
function describeSchema(schema: unknown): string[] {
  if (schema === null || typeof schema !== 'object') return [];
  const node = schema as Record<string, unknown>;
  const properties = node['properties'];
  if (properties === null || typeof properties !== 'object') return [];
  const required = new Set(Array.isArray(node['required']) ? (node['required'] as string[]) : []);

  return Object.entries(properties as Record<string, unknown>).map(([name, raw]) => {
    const prop = (raw ?? {}) as Record<string, unknown>;
    const type = Array.isArray(prop['enum'])
      ? (prop['enum'] as unknown[]).map(String).join(' \\| ')
      : typeof prop['type'] === 'string'
        ? String(prop['type'])
        : Array.isArray(prop['anyOf'])
          ? 'anyOf'
          : 'unknown';
    const flag = required.has(name) ? '**required**' : 'optional';
    const description = typeof prop['description'] === 'string' ? ` - ${prop['description']}` : '';
    return `${name}: ${type} (${flag})${description}`;
  });
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

export function renderReport(result: DiscoveryResult): string {
  const lines: string[] = [];
  const push = (...parts: string[]) => lines.push(...parts);

  const readOnly = result.classified.filter((tool) => tool.access === 'read-only');
  const writers = result.classified.filter((tool) => tool.access === 'write');
  const unknown = result.classified.filter((tool) => tool.access === 'unknown');

  push(`# ShopDeck MCP discovery report\n`);

  if (result.mode === 'mock') {
    push(
      `> ## ⚠️ SIMULATED RUN - NOT REAL SHOPDECK DATA\n`,
      `>\n`,
      `> This report was generated against \`src/mock/mock-shopdeck-server.ts\`, a local fake.\n`,
      `> Every tool name, field name and value below is **invented** to exercise this repo's\n`,
      `> own code paths. ShopDeck publishes no public MCP documentation, so nothing here\n`,
      `> describes their real contract.\n`,
      `>\n`,
      `> **Do not design the production database from this file.** Put real credentials in\n`,
      `> \`.env\`, run \`npm run discover\`, and this report is overwritten with real findings.\n`,
    );
  }

  push(
    `\nGenerated ${result.finishedAt} · run took ${(result.durationMs / 1000).toFixed(1)}s · ` +
      `mode: **${result.mode}**\n`,
  );

  // -- 1. Connection -------------------------------------------------------
  push(`\n## 1. Transport and authentication\n`);
  const connectionRows: string[][] = [['Endpoint', result.connection.url]];
  if (result.connection.protocolVersion) {
    connectionRows.push(['Protocol version', result.connection.protocolVersion]);
  }
  push(
    table(
      ['Property', 'Value'],
      [
        ...connectionRows,
        ['Transport used', `**${result.connection.transport}**`],
        ['Auth mode', result.connection.authMode],
        [
          'Server identity',
          `${result.connection.serverInfo?.name ?? 'unknown'} v${result.connection.serverInfo?.version ?? '?'}`,
        ],
        ['Connect time', `${result.connection.durationMs} ms`],
      ],
    ),
  );

  push(`\n### Transport negotiation\n`);
  push(
    table(
      ['Attempt', 'Transport', 'Result', 'Tries', 'Time', 'Detail'],
      result.connection.attempts.map((attempt, index) => [
        String(index + 1),
        attempt.transport,
        attempt.ok ? 'connected' : `failed (${attempt.failure?.kind ?? 'unknown'})`,
        String(attempt.tries),
        `${attempt.durationMs} ms`,
        attempt.failure?.message ? truncate(attempt.failure.message, 90) : '-',
      ]),
    ),
  );

  if (result.connection.capabilities) {
    push(`\n### Server capabilities\n`, codeBlock(result.connection.capabilities));
  }
  if (result.connection.instructions) {
    push(`\n### Server instructions\n`, `> ${result.connection.instructions.replace(/\n/g, '\n> ')}\n`);
  }

  push(`\n### Client configuration (secrets omitted)\n`);
  push(table(['Setting', 'Value'], Object.entries(result.config).map(([key, value]) => [key, value])));

  // -- 2. Inventory --------------------------------------------------------
  push(`\n## 2. What the server exposes\n`);
  push(
    table(
      ['Kind', 'Count'],
      [
        ['Tools', String(result.tools.length)],
        ['  read-only', String(readOnly.length)],
        ['  write / state-changing', String(writers.length)],
        ['  unclassified', String(unknown.length)],
        ['Resources', String(result.resources.length)],
        ['Resource templates', String(result.resourceTemplates.length)],
        ['Prompts', String(result.prompts.length)],
      ],
    ),
  );

  push(`\n### Tool index\n`);
  push(
    table(
      ['Tool', 'Access', 'Basis', 'Required args', 'Called?'],
      result.classified.map((tool) => {
        const sample = result.samples.find((record) => record.tool === tool.name);
        return [
          `\`${tool.name}\``,
          tool.access === 'write' ? (tool.destructive ? 'write (destructive)' : 'write') : tool.access,
          tool.basis,
          tool.requiredArgs.length ? tool.requiredArgs.map((arg) => `\`${arg}\``).join(', ') : '-',
          sample ? (sample.status === 'ok' ? 'yes' : sample.status) : 'no',
        ];
      }),
    ),
  );

  // -- 3. Tool detail ------------------------------------------------------
  push(`\n## 3. Every tool and its inputs\n`);
  for (const tool of result.classified) {
    push(`\n### \`${tool.name}\`${tool.title ? ` - ${tool.title}` : ''}\n`);
    push(
      `- **Access:** ${tool.access}${tool.destructive ? ' (destructive)' : ''} (${tool.basis})\n` +
        `- **Description:** ${tool.description ?? '_none given_'}\n`,
    );
    const described = describeSchema(tool.inputSchema);
    if (described.length) {
      push(`\n**Inputs**\n\n${described.map((line) => `- ${line}`).join('\n')}\n`);
    } else {
      push(`\n**Inputs:** none\n`);
    }
    push(`\n<details><summary>Full input schema</summary>\n\n${codeBlock(tool.inputSchema)}\n</details>\n`);
  }

  // -- 4. Order tools ------------------------------------------------------
  push(`\n## 4. Which tools give orders\n`);
  push(
    table(
      ['Need', 'Tool', 'Notes'],
      [
        ['All / filtered orders', result.orderTools.list ? `\`${result.orderTools.list}\`` : 'not found', ''],
        [
          "Today's orders",
          result.orderTools.today ? `\`${result.orderTools.today}\`` : 'not found',
          result.dateFilterNotes[0]?.finding ?? '',
        ],
        ['One order in full', result.orderTools.detail ? `\`${result.orderTools.detail}\`` : 'not found', ''],
        ['Search', result.orderTools.search ? `\`${result.orderTools.search}\`` : 'not found', ''],
        ['Counts / totals', result.orderTools.summary ? `\`${result.orderTools.summary}\`` : 'not found', ''],
      ],
    ),
  );

  // -- 5. Order fields -----------------------------------------------------
  push(`\n## 5. Order fields\n`);
  if (result.orderFields.length === 0) {
    push(`_No order-shaped payload was returned, so no field inventory could be built._\n`);
  } else {
    push(
      `Flattened from \`${result.orderFieldSource ?? 'unknown source'}\`. ` +
        `Example values are **masked** where they held customer PII.\n\n`,
    );
    push(
      table(
        ['Field', 'Type', 'Nullable', 'Example (masked)', 'PII'],
        result.orderFields.map((field) => [
          `\`${field.path}\``,
          field.type,
          field.nullable ? 'yes' : 'no',
          truncate(field.example, 48),
          field.masked ?? '-',
        ]),
      ),
    );
  }

  // -- 6. Pagination and filters -------------------------------------------
  push(`\n## 6. Pagination and date filtering\n`);
  for (const note of [...result.paginationNotes, ...result.dateFilterNotes]) {
    push(`\n**${note.label}**\n\n- ${note.finding}\n`);
    if (note.evidence) push(`\n${codeBlock(note.evidence)}`);
  }
  if (result.paginationNotes.length + result.dateFilterNotes.length === 0) {
    push(`_Not probed._\n`);
  }

  // -- 7. Errors and limits ------------------------------------------------
  push(`\n## 7. Error and rate-limit behaviour\n`);
  push(
    table(
      ['Measure', 'Value'],
      [
        ['Tool calls made', String(result.latency.calls)],
        ['Fastest', `${result.latency.minMs} ms`],
        ['Slowest', `${result.latency.maxMs} ms`],
        ['Mean', `${result.latency.meanMs} ms`],
        ['HTTP 429 seen', result.latency.sawRateLimit ? '**yes**' : 'no'],
        [
          'Failure kinds seen',
          result.latency.failureKinds.length ? result.latency.failureKinds.join(', ') : 'none',
        ],
      ],
    ),
  );
  for (const note of result.errorNotes) {
    push(`\n**${note.label}**\n\n- ${note.finding}\n`);
    if (note.evidence) push(`\n${codeBlock(note.evidence)}`);
  }

  // -- 8. Write tools ------------------------------------------------------
  push(`\n## 8. Write-back tools (listed, never called)\n`);
  push(
    `Discovery refuses to invoke these. They are what Phase 2 would use to push a ` +
      `confirmation result back into ShopDeck.\n\n`,
  );
  if (writers.length === 0 && unknown.length === 0) {
    push(`_The server exposes no write tools._\n`);
  }
  for (const tool of [...writers, ...unknown]) {
    const described = describeSchema(tool.inputSchema);
    push(
      `\n### \`${tool.name}\`${tool.destructive ? ' ⚠️ destructive' : ''}\n\n` +
        `${tool.description ?? '_no description_'}\n\n` +
        (described.length ? `${described.map((line) => `- ${line}`).join('\n')}\n` : `- no inputs\n`),
    );
  }

  // -- 9. Samples ----------------------------------------------------------
  push(`\n## 9. Saved samples\n`);
  push(
    table(
      ['Tool', 'Arguments', 'Status', 'Payload', 'Items', 'Time', 'File'],
      result.samples.map((record) => [
        `\`${record.tool}\``,
        record.args && Object.keys(record.args).length ? `\`${JSON.stringify(record.args)}\`` : '-',
        record.status,
        record.payloadKind ?? '-',
        record.itemCount === undefined ? '-' : String(record.itemCount),
        record.durationMs === undefined ? '-' : `${record.durationMs} ms`,
        record.file ? `\`${record.file}\`` : '-',
      ]),
    ),
  );

  // -- 10. Masking ---------------------------------------------------------
  push(`\n## 10. PII masking\n`);
  const maskRows = Object.entries(result.maskedCounts);
  push(
    maskRows.length
      ? table(['Category', 'Values masked'], maskRows.map(([key, count]) => [key, String(count)]))
      : `_No PII-shaped values were found in the saved samples._\n`,
  );

  // -- 11. Warnings --------------------------------------------------------
  if (result.warnings.length) {
    push(`\n## 11. Warnings from this run\n`);
    push(result.warnings.map((warning) => `- ${warning}`).join('\n'), '\n');
  }

  return lines.join('');
}
