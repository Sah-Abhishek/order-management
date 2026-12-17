/**
 * Configuration, loaded from the environment (.env).
 *
 * Rules this file enforces:
 *   - secrets are read from the environment only, never hardcoded;
 *   - secrets are never returned by describeConfig(), so anything that is
 *     logged or written into a report is safe to share.
 */
import 'dotenv/config';

import { hasStoredGrant } from './oauth-provider';

export type AuthMode = 'bearer' | 'oauth' | 'oauth_client_credentials' | 'none';
export type TransportPreference = 'auto' | 'streamable-http' | 'sse';

export class ConfigError extends Error {
  override name = 'ConfigError';
}

export interface ShopDeckConfig {
  /** MCP endpoint URL. */
  url: string;
  authMode: AuthMode;
  /** Bearer token. Present only when authMode === 'bearer'. */
  token?: string;
  oauth?: {
    clientId: string;
    clientSecret: string;
    scope?: string;
    issuer?: string;
  };
  extraHeaders: Record<string, string>;
  transport: TransportPreference;
  timeoutMs: number;
  retries: number;
  retryBackoffMs: number;
  callDelayMs: number;
  /** Phase 2 settings, carried here so there is a single config surface. */
  useMock: boolean;
  dbPath: string;
  syncIntervalSeconds: number;
}

function str(name: string): string | undefined {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed === '' ? undefined : trimmed;
}

function num(name: string, fallback: number): number {
  const raw = str(name);
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new ConfigError(`${name} must be a non-negative number, got ${JSON.stringify(raw)}`);
  }
  return parsed;
}

function parseHeaders(name: string): Record<string, string> {
  const raw = str(name);
  if (raw === undefined) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ConfigError(`${name} must be a JSON object, e.g. {"X-Seller-Id":"12345"}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ConfigError(`${name} must be a JSON object, e.g. {"X-Seller-Id":"12345"}`);
  }
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value !== 'string') {
      throw new ConfigError(`${name}: header ${JSON.stringify(key)} must have a string value`);
    }
    out[key] = value;
  }
  return out;
}

/**
 * Reads and validates configuration.
 *
 * @param overrides values that win over the environment (used by --mock, which
 *   points the client at a locally spawned fake server).
 */
export function loadConfig(overrides: Partial<ShopDeckConfig> = {}): ShopDeckConfig {
  const url = overrides.url ?? str('SHOPDECK_MCP_URL');
  if (!url) {
    throw new ConfigError(
      'SHOPDECK_MCP_URL is not set.\n' +
        '  Copy .env.example to .env and fill in the MCP endpoint ShopDeck gave you.\n' +
        '  To see the whole pipeline run without live credentials: npm run discover:mock',
    );
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('bad protocol');
    }
  } catch {
    throw new ConfigError(`SHOPDECK_MCP_URL must be an http(s) URL, got ${JSON.stringify(url)}`);
  }

  const authMode = (overrides.authMode ?? str('SHOPDECK_AUTH_MODE') ?? 'bearer') as AuthMode;
  if (!['bearer', 'oauth', 'oauth_client_credentials', 'none'].includes(authMode)) {
    throw new ConfigError(
      'SHOPDECK_AUTH_MODE must be bearer, oauth, oauth_client_credentials or none, ' +
        `got ${JSON.stringify(authMode)}`,
    );
  }

  let token: string | undefined;
  let oauth: ShopDeckConfig['oauth'];

  if (authMode === 'bearer') {
    token = overrides.token ?? str('SHOPDECK_MCP_TOKEN');
    if (!token) {
      throw new ConfigError(
        'SHOPDECK_AUTH_MODE=bearer but SHOPDECK_MCP_TOKEN is empty.\n' +
          '  Set the token in .env, or set SHOPDECK_AUTH_MODE=none for an unauthenticated server.',
      );
    }
  } else if (authMode === 'oauth') {
    // Nothing required here on purpose. Dynamic client registration means we
    // have no client id to configure, and the token is obtained interactively
    // by `npm run login`, which stores it outside .env.
    const scope = str('SHOPDECK_OAUTH_SCOPE');
    if (scope) oauth = { clientId: '', clientSecret: '', scope };
  } else if (authMode === 'oauth_client_credentials') {
    const clientId = str('SHOPDECK_OAUTH_CLIENT_ID');
    const clientSecret = str('SHOPDECK_OAUTH_CLIENT_SECRET');
    if (!clientId || !clientSecret) {
      throw new ConfigError(
        'SHOPDECK_AUTH_MODE=oauth_client_credentials requires both ' +
          'SHOPDECK_OAUTH_CLIENT_ID and SHOPDECK_OAUTH_CLIENT_SECRET.',
      );
    }
    oauth = {
      clientId,
      clientSecret,
      scope: str('SHOPDECK_OAUTH_SCOPE'),
      issuer: str('SHOPDECK_OAUTH_ISSUER'),
    };
  }

  const transport = (overrides.transport ?? str('SHOPDECK_TRANSPORT') ?? 'auto') as TransportPreference;
  if (!['auto', 'streamable-http', 'sse'].includes(transport)) {
    throw new ConfigError(
      `SHOPDECK_TRANSPORT must be auto, streamable-http or sse, got ${JSON.stringify(transport)}`,
    );
  }

  return {
    url,
    authMode,
    token,
    oauth,
    extraHeaders: overrides.extraHeaders ?? parseHeaders('SHOPDECK_EXTRA_HEADERS'),
    transport,
    timeoutMs: overrides.timeoutMs ?? num('SHOPDECK_TIMEOUT_MS', 30_000),
    retries: overrides.retries ?? num('SHOPDECK_RETRIES', 3),
    retryBackoffMs: overrides.retryBackoffMs ?? num('SHOPDECK_RETRY_BACKOFF_MS', 500),
    callDelayMs: overrides.callDelayMs ?? num('SHOPDECK_CALL_DELAY_MS', 250),
    useMock: overrides.useMock ?? resolveUseMock(url),
    dbPath: overrides.dbPath ?? str('SHOPDECK_DB_PATH') ?? 'data/shopdeck.db',
    syncIntervalSeconds: overrides.syncIntervalSeconds ?? num('SYNC_INTERVAL_SECONDS', 300),
  };
}

/**
 * The settings the dashboard needs, without requiring any ShopDeck credentials.
 *
 * The dashboard only reads SQLite, so it must start even when .env has no MCP
 * URL at all - loadConfig() would throw in that case.
 */
export function loadDbConfig(): { dbPath: string; useMock: boolean } {
  return {
    dbPath: str('SHOPDECK_DB_PATH') ?? 'data/shopdeck.db',
    useMock: resolveUseMock(),
  };
}

export interface VoiceConfig {
  /** Shared key the mid-call lookup tool must present. */
  toolKey?: string;
  /** Signing secret from the Sarvam webhook config. Returned once, at create. */
  webhookSecret?: string;
}

/**
 * Voice settings. Both are optional: with neither set the endpoints refuse
 * every request rather than running open, so a half-configured deployment
 * fails closed instead of accepting unsigned traffic.
 */
export function loadVoiceConfig(): VoiceConfig {
  const config: VoiceConfig = {};
  const toolKey = str('VOICE_TOOL_KEY');
  if (toolKey) config.toolKey = toolKey;
  const webhookSecret = str('SARVAM_WEBHOOK_SECRET');
  if (webhookSecret) config.webhookSecret = webhookSecret;
  return config;
}

export interface OutboundConfig {
  /** Workspace API key, sent as X-API-Key. Never logged. */
  apiKey: string;
  orgId: string;
  workspaceId: string;
  appId: string;
  appVersion: number;
  connectionId: string;
  /** E.164 number the agent dials from. */
  agentPhoneNumber: string;
}

const OUTBOUND_VARS = [
  'SARVAM_API_KEY',
  'SARVAM_ORG_ID',
  'SARVAM_WORKSPACE_ID',
  'SARVAM_APP_ID',
  'SARVAM_CONNECTION_ID',
  'SARVAM_AGENT_PHONE_NUMBER',
] as const;

/**
 * Settings for placing outbound calls.
 *
 * Returns the list of what is missing rather than throwing, so the CLI and the
 * UI can both say exactly which lines of .env are still blank instead of
 * failing with one opaque error.
 */
/**
 * A value copied out of .env.example and never edited. These read as "set" to
 * any naive check, so the config looks complete right up until Sarvam refuses
 * the call - which is the worst moment to find out.
 */
function isPlaceholder(value: string): boolean {
  return (
    /^<.*>$/.test(value) ||            // <SARVAM_APP_ID>
    /XXX/i.test(value) ||              // +91XXXXXXXXXX
    value.toLowerCase() === 'changeme'
  );
}

export function loadOutboundConfig():
  | { ok: true; config: OutboundConfig }
  | { ok: false; missing: string[] } {
  const missing = OUTBOUND_VARS.filter((name) => {
    const value = str(name);
    return value === undefined || isPlaceholder(value);
  });
  if (missing.length > 0) return { ok: false, missing: [...missing] };

  return {
    ok: true,
    config: {
      apiKey: str('SARVAM_API_KEY')!,
      orgId: str('SARVAM_ORG_ID')!,
      workspaceId: str('SARVAM_WORKSPACE_ID')!,
      appId: str('SARVAM_APP_ID')!,
      appVersion: num('SARVAM_APP_VERSION', 1),
      connectionId: str('SARVAM_CONNECTION_ID')!,
      agentPhoneNumber: str('SARVAM_AGENT_PHONE_NUMBER')!,
    },
  };
}

/**
 * A description of the configuration that is safe to print, log or paste into
 * a report: secrets are reduced to "set (N chars)".
 */
/**
 * USE_MOCK=1 forces sample data, USE_MOCK=0 forces live, and leaving it unset
 * decides automatically: sample data until ShopDeck is connected, live from the
 * moment it is. That way the demo works on a fresh clone and the seller never
 * has to edit a file after clicking Connect.
 */
function resolveUseMock(serverUrl?: string): boolean {
  const raw = (process.env['USE_MOCK'] ?? '').trim().toLowerCase();
  if (raw === '1' || raw === 'true' || raw === 'yes') return true;
  if (raw === '0' || raw === 'false' || raw === 'no') return false;
  return !hasStoredGrant(serverUrl);
}

export function describeConfig(config: ShopDeckConfig): Record<string, string> {
  const secret = (value?: string) => (value ? `set (${value.length} chars)` : 'not set');
  const described: Record<string, string> = {
    url: config.url,
    authMode: config.authMode,
    transport: config.transport,
    timeoutMs: String(config.timeoutMs),
    retries: String(config.retries),
    retryBackoffMs: String(config.retryBackoffMs),
    callDelayMs: String(config.callDelayMs),
    extraHeaders: Object.keys(config.extraHeaders).length
      ? Object.keys(config.extraHeaders).join(', ') + ' (values hidden)'
      : 'none',
  };
  if (config.authMode === 'bearer') {
    described['bearerToken'] = secret(config.token);
  }
  if (config.authMode === 'oauth') {
    described['oauthFlow'] = 'authorization code + PKCE, dynamic client registration';
    described['oauthScope'] = config.oauth?.scope ?? 'not set (server default)';
    described['token'] = 'stored by `npm run login`, not in .env';
  }
  if (config.authMode === 'oauth_client_credentials' && config.oauth) {
    described['oauthClientId'] = config.oauth.clientId;
    described['oauthClientSecret'] = secret(config.oauth.clientSecret);
    described['oauthScope'] = config.oauth.scope ?? 'not set';
    described['oauthIssuer'] = config.oauth.issuer ?? 'not set (discovered from server)';
  }
  return described;
}
