/**
 * Shared understanding of an MCP server's tools.
 *
 * Both discovery and sync need to answer the same questions: which tool is
 * safe to call, which one lists orders, which one returns a single order, and
 * what arguments can be sent without changing anything. That logic lives here
 * so the two never drift apart.
 */
import type { Tool } from '@modelcontextprotocol/sdk/types.js';

import { textOf } from './shopdeck-client';
import type { ClassifiedTool, ToolAccess } from './report';

/** Arguments discovery and sync both need when synthesising a safe call. */
export interface ArgHints {
  limit: number;
  date: string;
}

// ---------------------------------------------------------------------------
// Tool classification
// ---------------------------------------------------------------------------

/** Verbs that only read. Anchored at a token boundary so "settings" != "set". */
export const READ_TOKEN =
  /^(list|get|search|fetch|read|find|query|count|show|view|lookup|export|describe|summary|summarise|summarize|stats|status|report|preview|check)([_\-.]|$)/i;

export const WRITE_TOKEN =
  /(^|[_\-.])(create|update|upsert|cancel|delete|destroy|remove|add|set|send|book|assign|mark|edit|modify|patch|refund|dispatch|ship|confirm|push|sync|generate|issue|trigger|notify|reply|post|put|close|reopen|archive|restore|import|apply|approve|reject|schedule|register|enable|disable|pay|charge)([_\-.]|$)/i;

export const RISKY_DESCRIPTION =
  /(cannot be undone|irreversible|permanently|will be charged|charges the|sends? (an? )?(sms|whatsapp|email|message|otp)|notifies the customer|deletes|cancels the)/i;

export function argNames(schema: unknown): { required: string[]; optional: string[] } {
  if (schema === null || typeof schema !== 'object') return { required: [], optional: [] };
  const node = schema as Record<string, unknown>;
  const properties = node['properties'];
  if (properties === null || typeof properties !== 'object') return { required: [], optional: [] };
  const required = new Set(Array.isArray(node['required']) ? (node['required'] as string[]) : []);
  const all = Object.keys(properties as Record<string, unknown>);
  return {
    required: all.filter((name) => required.has(name)),
    optional: all.filter((name) => !required.has(name)),
  };
}

export function classifyTool(tool: Tool): ClassifiedTool {
  const annotations = tool.annotations ?? {};
  const description = tool.description ?? '';
  const { required, optional } = argNames(tool.inputSchema);

  let access: ToolAccess;
  let basis: string;
  const destructive = annotations.destructiveHint === true;

  if (annotations.readOnlyHint === true) {
    access = 'read-only';
    basis = 'annotations.readOnlyHint = true';
  } else if (annotations.readOnlyHint === false) {
    access = 'write';
    basis = 'annotations.readOnlyHint = false';
  } else if (destructive) {
    access = 'write';
    basis = 'annotations.destructiveHint = true';
  } else if (WRITE_TOKEN.test(tool.name)) {
    access = 'write';
    basis = 'no annotation; name contains a write verb';
  } else if (READ_TOKEN.test(tool.name)) {
    access = 'read-only';
    basis = 'no annotation; name starts with a read verb';
  } else {
    access = 'unknown';
    basis = 'no annotation and the name matches no known verb';
  }

  // A read-looking name with a dangerous description is not trusted.
  if (access === 'read-only' && basis.startsWith('no annotation') && RISKY_DESCRIPTION.test(description)) {
    access = 'unknown';
    basis = 'name looks read-only but the description describes a side effect';
  }

  return {
    name: tool.name,
    ...(tool.title ? { title: tool.title } : {}),
    ...(tool.description ? { description: tool.description } : {}),
    access,
    basis,
    destructive,
    inputSchema: tool.inputSchema,
    ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
    requiredArgs: required,
    optionalArgs: optional,
  };
}

/** The one guard that keeps discovery read-only. */
export function assertReadOnly(tool: ClassifiedTool): void {
  if (tool.access !== 'read-only') {
    throw new Error(
      `Refusing to call ${tool.name}: classified as ${tool.access} (${tool.basis}). ` +
        'Discovery never invokes anything that is not positively read-only.',
    );
  }
}

// ---------------------------------------------------------------------------
// Safe argument synthesis
// ---------------------------------------------------------------------------

export const ID_ARG = /(^|_)(order|shipment|awb|customer|product|item|invoice)_?(id|number|no)$|^id$/i;
export const DATE_ARG = /(date|day|from|to|since|until|start|end)/i;
export const LIMIT_ARG = /^(limit|page_?size|per_?page|count|max_?results)$/i;
export const PAGE_ARG = /^(page|page_?number|offset|skip)$/i;
export const QUERY_ARG = /^(q|query|search|keyword|term|phone|text)$/i;

export interface SynthesisedArgs {
  args: Record<string, unknown>;
  /** Required args that could not be filled safely. */
  missing: string[];
  /** True when the tool needs an id harvested from another call. */
  needsId: boolean;
}

export function propertyType(property: unknown): string {
  if (property === null || typeof property !== 'object') return 'unknown';
  const node = property as Record<string, unknown>;
  if (typeof node['type'] === 'string') return node['type'];
  if (Array.isArray(node['enum'])) return 'enum';
  if (Array.isArray(node['anyOf'])) return 'anyOf';
  return 'unknown';
}

export function firstEnumValue(property: unknown): unknown {
  if (property === null || typeof property !== 'object') return undefined;
  const values = (property as Record<string, unknown>)['enum'];
  return Array.isArray(values) ? values[0] : undefined;
}

/**
 * Builds arguments that are safe to send: today's date, a small limit, and an
 * id harvested from an earlier list call. Filters such as `status` are left
 * out so the call shows the server's default behaviour.
 */
export function synthesiseArgs(
  tool: ClassifiedTool,
  options: ArgHints,
  harvested: { orderId?: string; query?: string },
): SynthesisedArgs {
  const schema = (tool.inputSchema ?? {}) as Record<string, unknown>;
  const properties = (schema['properties'] ?? {}) as Record<string, unknown>;
  const args: Record<string, unknown> = {};
  const missing: string[] = [];
  let needsId = false;

  const fill = (name: string, isRequired: boolean): void => {
    const property = properties[name];
    const type = propertyType(property);

    if (ID_ARG.test(name)) {
      if (harvested.orderId) args[name] = harvested.orderId;
      else if (isRequired) needsId = true;
      return;
    }
    if (LIMIT_ARG.test(name) && (type === 'number' || type === 'integer')) {
      args[name] = options.limit;
      return;
    }
    if (DATE_ARG.test(name) && type === 'string') {
      args[name] = options.date;
      return;
    }
    if (QUERY_ARG.test(name) && type === 'string') {
      if (harvested.query) args[name] = harvested.query;
      else if (isRequired) missing.push(name);
      return;
    }
    if (!isRequired) return; // optional and not useful: leave it out

    if (type === 'enum') {
      const value = firstEnumValue(property);
      if (value !== undefined) args[name] = value;
      else missing.push(name);
      return;
    }
    if (PAGE_ARG.test(name)) {
      args[name] = 1;
      return;
    }
    if (type === 'boolean') {
      args[name] = false;
      return;
    }
    if (type === 'number' || type === 'integer') {
      args[name] = options.limit;
      return;
    }
    missing.push(name);
  };

  for (const name of tool.requiredArgs) fill(name, true);
  // Of the optional args, only date and limit are worth setting: they are what
  // the brief asks discovery to demonstrate, and they keep responses small.
  for (const name of tool.optionalArgs) {
    if (LIMIT_ARG.test(name) || DATE_ARG.test(name)) fill(name, false);
  }

  // A date range needs both ends, not just one.
  if ('from_date' in properties && 'to_date' in properties) {
    if (args['from_date'] !== undefined || args['to_date'] !== undefined) {
      args['from_date'] = options.date;
      args['to_date'] = options.date;
    }
  }
  // A single-day arg and a range are usually mutually exclusive.
  if (args['date'] !== undefined) {
    delete args['from_date'];
    delete args['to_date'];
  }

  return { args, missing, needsId };
}

// ---------------------------------------------------------------------------
// Payload inspection
// ---------------------------------------------------------------------------

export const ORDER_COLLECTION_KEY = /^(orders|data|items|results|records|rows|list|edges)$/i;
export const ORDER_ID_KEY = /^(order_?id|orderId|id|order_?number|orderNumber)$/i;

export function payloadKindOf(result: {
  structuredContent?: unknown;
  content?: unknown;
}): 'structuredContent' | 'json-text' | 'text' | 'empty' {
  if (result.structuredContent !== undefined) return 'structuredContent';
  const text = textOf(result as never);
  if (!text) return 'empty';
  try {
    JSON.parse(text);
    return 'json-text';
  } catch {
    return 'text';
  }
}

/** Finds the array of order-shaped objects inside an arbitrary payload. */
export function findOrderArray(payload: unknown): unknown[] | undefined {
  if (Array.isArray(payload)) return payload;
  if (payload === null || typeof payload !== 'object') return undefined;

  const entries = Object.entries(payload as Record<string, unknown>);
  for (const [key, value] of entries) {
    if (ORDER_COLLECTION_KEY.test(key) && Array.isArray(value)) return value;
  }
  for (const [, value] of entries) {
    const nested = Array.isArray(value) ? value : undefined;
    if (nested?.some((item) => item !== null && typeof item === 'object')) return nested;
  }
  return undefined;
}

/** True when the payload is one order rather than a collection of them. */
export function isSingleOrderPayload(payload: unknown): boolean {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return false;
  return Object.keys(payload as Record<string, unknown>).some((key) => ORDER_ID_KEY.test(key));
}

/**
 * Finds the single order object in a detail-style payload. Unlike
 * findOrderArray() this never descends into a collection: an order's own
 * `items` array must not be mistaken for the order itself.
 */
export function findOrderObject(payload: unknown): unknown {
  if (Array.isArray(payload)) return payload[0];
  if (payload === null || typeof payload !== 'object') return undefined;
  const node = payload as Record<string, unknown>;
  for (const key of ['order', 'data', 'result', 'record']) {
    const value = node[key];
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value;
  }
  return payload;
}

export function harvestOrderIds(payload: unknown, found: string[] = []): string[] {
  if (found.length >= 5) return found;
  if (Array.isArray(payload)) {
    for (const item of payload) harvestOrderIds(item, found);
    return found;
  }
  if (payload === null || typeof payload !== 'object') return found;
  for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
    if (ORDER_ID_KEY.test(key) && (typeof value === 'string' || typeof value === 'number')) {
      const id = String(value);
      if (!found.includes(id)) found.push(id);
    } else if (typeof value === 'object') {
      harvestOrderIds(value, found);
    }
  }
  return found;
}

export const PAGINATION_KEY =
  /(cursor|next_?page|page_?token|has_?more|total_?count|total_?pages|next|offset|page_?info)/i;

/** Pulls out whatever the payload says about pagination. */
export function findPaginationHints(payload: unknown, prefix = '$'): Array<{ path: string; value: unknown }> {
  const hits: Array<{ path: string; value: unknown }> = [];
  const walk = (node: unknown, pathSoFar: string, depth: number): void => {
    if (depth > 4 || node === null || typeof node !== 'object' || Array.isArray(node)) return;
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      const here = `${pathSoFar}.${key}`;
      if (PAGINATION_KEY.test(key) && (value === null || typeof value !== 'object')) {
        hits.push({ path: here, value });
      } else if (typeof value === 'object' && !Array.isArray(value)) {
        walk(value, here, depth + 1);
      }
    }
  };
  walk(payload, prefix, 0);
  return hits;
}

export function findCursorValue(payload: unknown): { key: string; value: string } | undefined {
  for (const hint of findPaginationHints(payload)) {
    if (/cursor|page_?token|next/i.test(hint.path) && typeof hint.value === 'string' && hint.value) {
      return { key: hint.path.split('.').pop()!, value: hint.value };
    }
  }
  return undefined;
}

/** Works out which read-only tool answers which question about orders. */
export function pickOrderTools(readOnly: ClassifiedTool[]): {
  list?: ClassifiedTool;
  detail?: ClassifiedTool;
  search?: ClassifiedTool;
  summary?: ClassifiedTool;
} {
  const list = readOnly.find(
    (tool) => /order/i.test(tool.name) && /^(list|get_all|fetch|query)/i.test(tool.name),
  );
  const detail = readOnly.find(
    (tool) => /order/i.test(tool.name) && tool.requiredArgs.some((arg) => ID_ARG.test(arg)),
  );
  const search = readOnly.find((tool) => /search/i.test(tool.name));
  const summary = readOnly.find((tool) => /(summary|count|stat)/i.test(tool.name));
  return {
    ...(list ? { list } : {}),
    ...(detail ? { detail } : {}),
    ...(search ? { search } : {}),
    ...(summary ? { summary } : {}),
  };
}
