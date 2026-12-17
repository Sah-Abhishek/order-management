/**
 * The OAuth flow as the dashboard drives it.
 *
 * The seller clicks "Connect ShopDeck", gets sent to ShopDeck's own login, and
 * comes back to /api/auth/callback. No terminal, no token pasted anywhere. The
 * CLI (`npm run login`) stays as a fallback for headless setups and shares both
 * the token file and the registered client.
 */

import { auth } from '@modelcontextprotocol/sdk/client/auth.js';

import { ConfigError, loadConfig, type ShopDeckConfig } from './config';
import { APP_CALLBACK_PATH, FileOAuthProvider } from './oauth-provider';

export interface ConnectionStatus {
  /** SHOPDECK_MCP_URL is set and valid. */
  configured: boolean;
  /** A usable grant is stored. */
  connected: boolean;
  /** A client has been registered with ShopDeck (DCR). */
  registered: boolean;
  authorisedAt?: string;
  serverUrl?: string;
  /** Why we cannot even offer a Connect button. */
  problem?: string;
  /** True when auth is not OAuth, so the button does not apply. */
  manualAuth?: boolean;
}

function configOrProblem(): { config?: ShopDeckConfig; problem?: string } {
  try {
    return { config: loadConfig() };
  } catch (error) {
    if (error instanceof ConfigError) return { problem: error.message };
    throw error;
  }
}

export function providerFor(config: ShopDeckConfig, origin?: string): FileOAuthProvider {
  return new FileOAuthProvider({
    serverUrl: config.url,
    ...(origin ? { redirectUrl: new URL(APP_CALLBACK_PATH, origin).toString() } : {}),
    ...(config.oauth?.scope ? { scope: config.oauth.scope } : {}),
  });
}

/** Never throws: the dashboard has to render whatever the configuration is. */
export function connectionStatus(): ConnectionStatus {
  const { config, problem } = configOrProblem();
  if (!config) return { configured: false, connected: false, registered: false, ...(problem ? { problem } : {}) };

  if (config.authMode !== 'oauth') {
    return {
      configured: true,
      connected: config.authMode === 'none' || Boolean(config.token),
      registered: false,
      serverUrl: config.url,
      manualAuth: true,
    };
  }

  const described = providerFor(config).describe();
  return {
    configured: true,
    connected: described.loggedIn,
    registered: described.registered,
    ...(described.authorisedAt ? { authorisedAt: described.authorisedAt } : {}),
    serverUrl: config.url,
  };
}

/**
 * Returns the URL to send the browser to, or null when a grant already exists.
 * Registers a client with ShopDeck on first use.
 */
export async function beginAuth(origin: string): Promise<string | null> {
  const config = loadConfig();
  if (config.authMode !== 'oauth') {
    throw new Error(
      `SHOPDECK_AUTH_MODE is ${config.authMode}, so there is nothing to connect in the browser.`,
    );
  }

  const provider = providerFor(config, origin);
  const result = await auth(provider, {
    serverUrl: config.url,
    ...(config.oauth?.scope ? { scope: config.oauth.scope } : {}),
  });

  if (result === 'AUTHORIZED') return null;

  const url = provider.authorizationUrl;
  if (!url) {
    throw new Error('ShopDeck did not return an authorisation URL. Check SHOPDECK_MCP_URL.');
  }
  return url.toString();
}

/** Exchanges the authorization code for tokens, after checking the state. */
export async function completeAuth(
  origin: string,
  code: string,
  state: string | null,
): Promise<void> {
  const config = loadConfig();
  const provider = providerFor(config, origin);

  const expected = provider.expectedState();
  if (expected && state !== expected) {
    throw new Error('This redirect did not match the connection that was started. Nothing was saved.');
  }

  const result = await auth(provider, {
    serverUrl: config.url,
    authorizationCode: code,
    ...(config.oauth?.scope ? { scope: config.oauth.scope } : {}),
  });

  if (result !== 'AUTHORIZED') {
    throw new Error('ShopDeck did not issue a token for that authorisation code.');
  }
}

export function disconnect(): void {
  const { config } = configOrProblem();
  if (!config) return;
  providerFor(config).invalidateCredentials('all');
}
