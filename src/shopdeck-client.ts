/**
 * A reusable MCP client for ShopDeck's seller server.
 *
 * - Streamable HTTP first, falling back to the older SSE transport.
 * - Bearer token or OAuth 2.0 client-credentials auth.
 * - Per-request timeouts, retry with exponential backoff and jitter, and
 *   errors that say what actually went wrong and what to do about it.
 *
 * Nothing in here is discovery-specific: sync.py's successor (src/sync.ts) and
 * the Next.js dashboard use the same class.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport, SseError } from '@modelcontextprotocol/sdk/client/sse.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { ClientCredentialsProvider } from '@modelcontextprotocol/sdk/client/auth-extensions.js';
import { FileOAuthProvider } from './oauth-provider';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type {
  CallToolResult,
  Implementation,
  Prompt,
  Resource,
  ResourceTemplate,
  ServerCapabilities,
  Tool,
} from '@modelcontextprotocol/sdk/types.js';

import type { AuthMode, ShopDeckConfig } from './config';

export type TransportKind = 'streamable-http' | 'sse';

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class ShopDeckError extends Error {
  override name = 'ShopDeckError';
  /** Advice printed under the message: what the operator should do next. */
  readonly hint?: string;
  constructor(message: string, options?: { cause?: unknown; hint?: string }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.hint = options?.hint;
  }
}

export class ShopDeckAuthError extends ShopDeckError {
  override name = 'ShopDeckAuthError';
}
export class ShopDeckConnectionError extends ShopDeckError {
  override name = 'ShopDeckConnectionError';
}
export class ShopDeckTimeoutError extends ShopDeckError {
  override name = 'ShopDeckTimeoutError';
}
export class ShopDeckRateLimitError extends ShopDeckError {
  override name = 'ShopDeckRateLimitError';
}
/** The server answered, but the tool itself reported a failure. */
export class ShopDeckToolError extends ShopDeckError {
  override name = 'ShopDeckToolError';
  constructor(
    readonly toolName: string,
    message: string,
    readonly result: CallToolResult,
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// Error classification
// ---------------------------------------------------------------------------

export type FailureKind =
  | 'auth'
  | 'rate-limit'
  | 'timeout'
  | 'transport-unsupported'
  | 'network'
  | 'server'
  | 'bad-request'
  | 'unknown';

export interface ClassifiedFailure {
  kind: FailureKind;
  retryable: boolean;
  status?: number;
  message: string;
  hint?: string;
}

const STATUS_IN_MESSAGE = /\b(?:HTTP|status(?: code)?:?)\s*(\d{3})\b/i;

function statusOf(error: unknown): number | undefined {
  if (error instanceof StreamableHTTPError || error instanceof SseError) {
    if (typeof error.code === 'number' && error.code >= 100 && error.code < 600) return error.code;
  }
  const message = error instanceof Error ? error.message : String(error);
  const match = STATUS_IN_MESSAGE.exec(message);
  if (match?.[1]) return Number(match[1]);
  return undefined;
}

/** Walks the `cause` chain so a wrapped network error is still recognised. */
function messageChain(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; current instanceof Error && depth < 6; depth += 1) {
    parts.push(current.message);
    const errno = (current as NodeJS.ErrnoException).code;
    if (typeof errno === 'string') parts.push(errno);
    current = current.cause;
  }
  if (parts.length === 0) parts.push(String(error));
  return parts.join(' | ');
}

export function classifyFailure(error: unknown, authMode?: AuthMode): ClassifiedFailure {
  const chain = messageChain(error);
  const status = statusOf(error);
  const base = { message: error instanceof Error ? error.message : String(error) };

  if (error instanceof UnauthorizedError || status === 401 || status === 403) {
    return {
      ...base,
      kind: 'auth',
      retryable: false,
      status,
      hint:
        authMode === 'oauth'
          ? 'No valid ShopDeck grant on this machine. Run `npm run login` to authorise ' +
            'in your browser; the grant may simply have expired. ' +
            'A 403 instead means the login worked but lacks the scope for this tool.'
          : 'Check SHOPDECK_MCP_TOKEN (or the OAuth client id/secret and scope) in .env. ' +
            'A 403 usually means the credential is valid but lacks the scope for this tool.',
    };
  }

  if (status === 429) {
    return {
      ...base,
      kind: 'rate-limit',
      retryable: true,
      status,
      hint: 'Raise SHOPDECK_CALL_DELAY_MS to space calls out.',
    };
  }

  if (status !== undefined && status >= 500) {
    return { ...base, kind: 'server', retryable: true, status };
  }

  if (status === 404 || status === 405 || status === 406 || status === 415) {
    return {
      ...base,
      kind: 'transport-unsupported',
      retryable: false,
      status,
      hint: 'The endpoint does not speak this transport at this path. Trying the other transport.',
    };
  }

  if (status === 400) {
    return { ...base, kind: 'bad-request', retryable: false, status };
  }

  if (/timed out|timeout|AbortError|-32001/i.test(chain)) {
    return {
      ...base,
      kind: 'timeout',
      retryable: true,
      hint: 'Raise SHOPDECK_TIMEOUT_MS if ShopDeck is simply slow for this tool.',
    };
  }

  if (/ENOTFOUND|EAI_AGAIN/i.test(chain)) {
    return {
      ...base,
      kind: 'network',
      retryable: false,
      hint: 'The hostname in SHOPDECK_MCP_URL does not resolve. Check the URL for typos.',
    };
  }

  if (/fetch failed|ECONNREFUSED|ECONNRESET|EPIPE|ETIMEDOUT|socket hang up|network/i.test(chain)) {
    return {
      ...base,
      kind: 'network',
      retryable: true,
      hint: 'Could not reach the server. Check the URL, your network and any VPN or firewall.',
    };
  }

  return { ...base, kind: 'unknown', retryable: false };
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export interface ConnectionAttempt {
  transport: TransportKind;
  ok: boolean;
  durationMs: number;
  tries: number;
  failure?: ClassifiedFailure;
}

export interface ConnectionInfo {
  url: string;
  transport: TransportKind;
  authMode: AuthMode;
  connectedAt: string;
  durationMs: number;
  serverInfo?: Implementation;
  protocolVersion?: string;
  capabilities?: ServerCapabilities;
  instructions?: string;
  /** Every transport tried, in order, including the ones that failed. */
  attempts: ConnectionAttempt[];
}

/** One tool call, kept so the report can describe latency and rate limits. */
export interface CallRecord {
  tool: string;
  startedAt: string;
  durationMs: number;
  tries: number;
  outcome: 'ok' | 'tool-error' | 'failed';
  failureKind?: FailureKind;
  message?: string;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type Logger = (level: LogLevel, message: string) => void;

/** Logs to stderr, so stdout stays clean for piping. */
export const consoleLogger: Logger = (level, message) => {
  const stamp = new Date().toISOString().slice(11, 19);
  process.stderr.write(`[${stamp}] ${level.toUpperCase().padEnd(5)} ${message}\n`);
};

export const silentLogger: Logger = () => {};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class ShopDeckClient {
  readonly #config: ShopDeckConfig;
  readonly #log: Logger;
  readonly #callLog: CallRecord[] = [];
  #client?: Client;
  #transport?: Transport;
  #connection?: ConnectionInfo;

  constructor(config: ShopDeckConfig, options: { logger?: Logger } = {}) {
    this.#config = config;
    this.#log = options.logger ?? consoleLogger;
  }

  get config(): ShopDeckConfig {
    return this.#config;
  }

  get connection(): ConnectionInfo | undefined {
    return this.#connection;
  }

  get callLog(): readonly CallRecord[] {
    return this.#callLog;
  }

  get isConnected(): boolean {
    return this.#client !== undefined;
  }

  // -- connection ----------------------------------------------------------

  /**
   * Connects, trying Streamable HTTP then SSE (unless SHOPDECK_TRANSPORT pins
   * one). Auth failures stop the sequence immediately: a different transport
   * will not fix a bad token.
   */
  async connect(): Promise<ConnectionInfo> {
    if (this.#connection) return this.#connection;

    const attempts: ConnectionAttempt[] = [];
    const started = Date.now();

    for (const [index, kind] of this.#transportOrder().entries()) {
      const isLast = index === this.#transportOrder().length - 1;
      const attemptStarted = Date.now();
      let tries = 0;

      try {
        this.#log('info', `Connecting over ${kind} to ${this.#config.url}`);
        await this.#withRetry(
          `connect:${kind}`,
          async () => {
            tries += 1;
            await this.#openSession(kind);
          },
          () => tries,
        );

        const client = this.#client;
        if (!client) throw new ShopDeckConnectionError('Transport opened but no session was created.');

        attempts.push({ transport: kind, ok: true, durationMs: Date.now() - attemptStarted, tries });
        this.#connection = {
          url: this.#config.url,
          transport: kind,
          authMode: this.#config.authMode,
          connectedAt: new Date().toISOString(),
          durationMs: Date.now() - started,
          serverInfo: client.getServerVersion(),
          capabilities: client.getServerCapabilities(),
          instructions: client.getInstructions(),
          attempts,
        };
        this.#log(
          'info',
          `Connected over ${kind} to ${this.#connection.serverInfo?.name ?? 'unknown server'} ` +
            `v${this.#connection.serverInfo?.version ?? '?'} in ${this.#connection.durationMs}ms`,
        );
        return this.#connection;
      } catch (error) {
        const failure = classifyFailure(error, this.#config.authMode);
        attempts.push({
          transport: kind,
          ok: false,
          durationMs: Date.now() - attemptStarted,
          tries,
          failure,
        });
        await this.#discardSession();

        this.#log('warn', `${kind} failed (${failure.kind}): ${failure.message}`);

        if (failure.kind === 'auth') {
          throw new ShopDeckAuthError(
            `Authentication was rejected by ${this.#config.url} (${failure.status ?? 'no status'}).`,
            { cause: error, hint: failure.hint },
          );
        }
        if (isLast) {
          const summary = attempts
            .map((a) => `  - ${a.transport}: ${a.failure?.kind ?? 'failed'} - ${a.failure?.message ?? ''}`)
            .join('\n');
          throw new ShopDeckConnectionError(
            `Could not connect to the ShopDeck MCP server at ${this.#config.url}.\n${summary}`,
            { cause: error, hint: failure.hint },
          );
        }
      }
    }

    throw new ShopDeckConnectionError('No transport was attempted - check SHOPDECK_TRANSPORT.');
  }

  #transportOrder(): TransportKind[] {
    if (this.#config.transport !== 'auto') return [this.#config.transport];
    // A URL ending in /sse is almost always a legacy SSE endpoint; try it first.
    return new URL(this.#config.url).pathname.replace(/\/+$/, '').endsWith('/sse')
      ? ['sse', 'streamable-http']
      : ['streamable-http', 'sse'];
  }

  async #openSession(kind: TransportKind): Promise<void> {
    await this.#discardSession();
    const client = new Client(
      { name: 'shopdeck-order-confirmation', version: '0.1.0' },
      { capabilities: {} },
    );
    const transport = this.#buildTransport(kind);
    await client.connect(transport, { timeout: this.#config.timeoutMs });
    this.#client = client;
    this.#transport = transport;
  }

  #buildTransport(kind: TransportKind): Transport {
    const url = new URL(this.#config.url);
    const headers = this.#headers();
    const authProvider = this.#authProvider();

    if (kind === 'streamable-http') {
      return new StreamableHTTPClientTransport(url, {
        ...(authProvider ? { authProvider } : {}),
        requestInit: { headers },
      });
    }

    // The SSE transport does not attach the Authorization header to the GET
    // that opens the stream once eventSourceInit is set, so add it by hand.
    return new SSEClientTransport(url, {
      ...(authProvider ? { authProvider } : {}),
      requestInit: { headers },
      eventSourceInit: {
        fetch: (input, init) => {
          // Merge through a Headers object, which matches names
          // case-insensitively. Spreading two plain objects instead would leave
          // both `authorization` and `Authorization` in place, and fetch joins
          // duplicates into one comma-separated value that servers reject.
          const merged = new Headers(init?.headers);
          for (const [name, value] of Object.entries(headers)) merged.set(name, value);
          return fetch(input, { ...(init as RequestInit), headers: merged });
        },
      },
    });
  }

  #headers(): Record<string, string> {
    const headers: Record<string, string> = { ...this.#config.extraHeaders };
    if (this.#config.authMode === 'bearer' && this.#config.token) {
      headers['Authorization'] = `Bearer ${this.#config.token}`;
    }
    return headers;
  }

  #authProvider(): OAuthClientProvider | undefined {
    const { authMode, oauth } = this.#config;

    // Authorization code + DCR. The token was obtained by `npm run login` and
    // read back from disk; nothing here can open a browser, so an expired or
    // missing grant surfaces as an auth error telling you to log in again.
    if (authMode === 'oauth') {
      return new FileOAuthProvider({
        serverUrl: this.#config.url,
        ...(oauth?.scope ? { scope: oauth.scope } : {}),
      });
    }

    if (authMode !== 'oauth_client_credentials' || !oauth) return undefined;
    const base = {
      clientId: oauth.clientId,
      clientSecret: oauth.clientSecret,
      clientName: 'ShopDeck order confirmation',
      ...(oauth.scope ? { scope: oauth.scope } : {}),
    };
    return oauth.issuer
      ? new ClientCredentialsProvider({ ...base, expectedIssuer: oauth.issuer })
      : new ClientCredentialsProvider(base);
  }

  async #discardSession(): Promise<void> {
    const client = this.#client;
    const transport = this.#transport;
    this.#client = undefined;
    this.#transport = undefined;
    try {
      await client?.close();
    } catch {
      /* already gone */
    }
    try {
      await transport?.close();
    } catch {
      /* already gone */
    }
  }

  /** Closes the session. Safe to call more than once. */
  async close(): Promise<void> {
    if (this.#client) this.#log('info', 'Closing MCP session');
    await this.#discardSession();
    this.#connection = undefined;
  }

  // -- retry ---------------------------------------------------------------

  async #withRetry<T>(label: string, operation: () => Promise<T>, tryCount?: () => number): Promise<T> {
    const maxAttempts = Math.max(1, this.#config.retries);
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await operation();
      } catch (error) {
        lastError = error;
        const failure = classifyFailure(error, this.#config.authMode);
        const isLast = attempt === maxAttempts;
        if (!failure.retryable || isLast) {
          void tryCount?.();
          throw error;
        }
        const backoff = Math.round(
          this.#config.retryBackoffMs * 2 ** (attempt - 1) * (0.75 + Math.random() * 0.5),
        );
        this.#log(
          'warn',
          `${label} failed (${failure.kind}), retrying in ${backoff}ms ` +
            `[attempt ${attempt}/${maxAttempts}]: ${failure.message}`,
        );
        await sleep(backoff);
      }
    }
    throw lastError;
  }

  #requireClient(): Client {
    if (!this.#client) {
      throw new ShopDeckError('Not connected.', { hint: 'Call connect() before using the client.' });
    }
    return this.#client;
  }

  // -- reads ---------------------------------------------------------------

  /** Every tool the server exposes, following pagination cursors. */
  async listTools(): Promise<Tool[]> {
    const client = this.#requireClient();
    const tools: Tool[] = [];
    let cursor: string | undefined;
    do {
      const page: { tools: Tool[]; nextCursor?: string } = await this.#withRetry('listTools', () =>
        client.listTools(cursor === undefined ? {} : { cursor }, { timeout: this.#config.timeoutMs }),
      );
      tools.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor);
    return tools;
  }

  async listResources(): Promise<Resource[]> {
    const client = this.#requireClient();
    if (!client.getServerCapabilities()?.resources) return [];
    const resources: Resource[] = [];
    let cursor: string | undefined;
    do {
      const page: { resources: Resource[]; nextCursor?: string } = await this.#withRetry(
        'listResources',
        () =>
          client.listResources(cursor === undefined ? {} : { cursor }, {
            timeout: this.#config.timeoutMs,
          }),
      );
      resources.push(...page.resources);
      cursor = page.nextCursor;
    } while (cursor);
    return resources;
  }

  async listResourceTemplates(): Promise<ResourceTemplate[]> {
    const client = this.#requireClient();
    if (!client.getServerCapabilities()?.resources) return [];
    const page: { resourceTemplates: ResourceTemplate[] } = await this.#withRetry(
      'listResourceTemplates',
      () => client.listResourceTemplates({}, { timeout: this.#config.timeoutMs }),
    );
    return page.resourceTemplates;
  }

  async listPrompts(): Promise<Prompt[]> {
    const client = this.#requireClient();
    if (!client.getServerCapabilities()?.prompts) return [];
    const prompts: Prompt[] = [];
    let cursor: string | undefined;
    do {
      const page: { prompts: Prompt[]; nextCursor?: string } = await this.#withRetry('listPrompts', () =>
        client.listPrompts(cursor === undefined ? {} : { cursor }, { timeout: this.#config.timeoutMs }),
      );
      prompts.push(...page.prompts);
      cursor = page.nextCursor;
    } while (cursor);
    return prompts;
  }

  async readResource(uri: string): Promise<unknown> {
    const client = this.#requireClient();
    return this.#withRetry('readResource', () =>
      client.readResource({ uri }, { timeout: this.#config.timeoutMs }),
    );
  }

  /**
   * Calls a tool.
   *
   * @param options.raiseOnError throw ShopDeckToolError when the tool reports
   *   a failure. Discovery sets this to false so it can record the error shape.
   */
  async callTool(
    name: string,
    args: Record<string, unknown> = {},
    options: { raiseOnError?: boolean; timeoutMs?: number } = {},
  ): Promise<CallToolResult> {
    const client = this.#requireClient();
    const raiseOnError = options.raiseOnError ?? true;
    const startedAt = new Date().toISOString();
    const start = Date.now();
    let tries = 0;

    try {
      const result = (await this.#withRetry(`callTool:${name}`, async () => {
        tries += 1;
        return client.callTool(
          { name, arguments: args },
          undefined,
          { timeout: options.timeoutMs ?? this.#config.timeoutMs },
        );
      })) as CallToolResult;

      const isError = result.isError === true;
      this.#callLog.push({
        tool: name,
        startedAt,
        durationMs: Date.now() - start,
        tries,
        outcome: isError ? 'tool-error' : 'ok',
        ...(isError ? { message: textOf(result) } : {}),
      });

      if (isError && raiseOnError) {
        throw new ShopDeckToolError(name, `Tool ${name} reported an error: ${textOf(result)}`, result);
      }
      return result;
    } catch (error) {
      if (error instanceof ShopDeckToolError) throw error;
      const failure = classifyFailure(error, this.#config.authMode);
      this.#callLog.push({
        tool: name,
        startedAt,
        durationMs: Date.now() - start,
        tries,
        outcome: 'failed',
        failureKind: failure.kind,
        message: failure.message,
      });
      if (failure.kind === 'rate-limit') {
        throw new ShopDeckRateLimitError(`Rate limited while calling ${name}.`, {
          cause: error,
          hint: failure.hint,
        });
      }
      if (failure.kind === 'timeout') {
        throw new ShopDeckTimeoutError(
          `Timed out after ${options.timeoutMs ?? this.#config.timeoutMs}ms while calling ${name}.`,
          { cause: error, hint: failure.hint },
        );
      }
      if (failure.kind === 'auth') {
        throw new ShopDeckAuthError(`Not authorised to call ${name}.`, {
          cause: error,
          hint: failure.hint,
        });
      }
      throw new ShopDeckError(`Calling ${name} failed: ${failure.message}`, {
        cause: error,
        hint: failure.hint,
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Result helpers
// ---------------------------------------------------------------------------

/** Concatenates the text blocks of a tool result. */
export function textOf(result: CallToolResult): string {
  return (result.content ?? [])
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
    .trim();
}

/**
 * The useful payload of a tool result: structured content when the server
 * sends it, otherwise JSON parsed out of the text blocks, otherwise the raw
 * text. MCP servers differ here, so every caller goes through this.
 */
export function extractPayload(result: CallToolResult): unknown {
  if (result.structuredContent !== undefined) return result.structuredContent;
  const text = textOf(result);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
