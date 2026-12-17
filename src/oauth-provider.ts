/**
 * OAuth for ShopDeck's MCP server.
 *
 * ShopDeck advertises `authorization_code` + PKCE (S256) + dynamic client
 * registration, and NO `client_credentials` grant. So there is no headless
 * path: a person has to approve the connection once in a browser. After that
 * the tokens sit in `.oauth-tokens.json` and every later run is silent.
 *
 * Dynamic client registration is what makes this bearable — we register our own
 * client against /oauth/register instead of waiting for ShopDeck to issue
 * credentials by hand.
 *
 * The token file is chmod 600 and gitignored. It is the one real secret this
 * project stores, so nothing here ever logs its contents.
 */

import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import process from 'node:process';

import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type {
  OAuthClientInformationFull,
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';

/**
 * Fixed, because the redirect URI is registered with ShopDeck during DCR and
 * has to match byte for byte on every later login.
 */
export const DEFAULT_CALLBACK_PORT = 7429;
export const DEFAULT_TOKEN_FILE = '.oauth-tokens.json';

/** Where the dashboard receives the redirect. */
export const APP_CALLBACK_PATH = '/api/auth/callback';

/**
 * Every redirect URI this project may hand to ShopDeck, registered together so
 * a single client works from the dashboard (whichever dev port Next picked) and
 * from the terminal. A redirect URI must match a registered one exactly, and
 * re-registering on every port change would be miserable.
 */
export function redirectUris(extra?: string): string[] {
  const uris = [`http://127.0.0.1:${DEFAULT_CALLBACK_PORT}/callback`];
  for (const host of ['localhost', '127.0.0.1']) {
    for (const port of [3000, 3001, 3002]) {
      uris.push(`http://${host}:${port}${APP_CALLBACK_PATH}`);
    }
  }
  if (extra && !uris.includes(extra)) uris.unshift(extra);
  return uris;
}

interface StoredEntry {
  clientInformation?: OAuthClientInformationFull;
  tokens?: OAuthTokens;
  codeVerifier?: string;
  state?: string;
  /** Recorded so `npm run login` can say how old the grant is. */
  authorisedAt?: string;
}

type Store = Record<string, StoredEntry>;

export interface FileOAuthProviderOptions {
  /** MCP server URL — the store is keyed by it, so two servers never mix. */
  serverUrl: string;
  tokenFile?: string;
  callbackPort?: number;
  /** Overrides the callback, so the dashboard can receive the redirect itself. */
  redirectUrl?: string;
  scope?: string;
  /** Called with the URL the person has to open. */
  onAuthorizationUrl?: (url: URL) => void | Promise<void>;
}

export class FileOAuthProvider implements OAuthClientProvider {
  readonly #serverUrl: string;
  readonly #file: string;
  readonly #port: number;
  readonly #scope: string | undefined;
  readonly #redirectUrl: string | undefined;
  readonly #onAuthorizationUrl: FileOAuthProviderOptions['onAuthorizationUrl'];

  /** Set when the SDK asks us to send the person to the authorization page. */
  authorizationUrl: URL | undefined;

  constructor(options: FileOAuthProviderOptions) {
    this.#serverUrl = options.serverUrl;
    this.#file = resolve(options.tokenFile ?? DEFAULT_TOKEN_FILE);
    this.#port = options.callbackPort ?? DEFAULT_CALLBACK_PORT;
    this.#scope = options.scope;
    this.#redirectUrl = options.redirectUrl;
    this.#onAuthorizationUrl = options.onAuthorizationUrl;
  }

  // ---------------------------------------------------------------- storage

  #readStore(): Store {
    if (!existsSync(this.#file)) return {};
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.#file, 'utf8'));
      return parsed && typeof parsed === 'object' ? (parsed as Store) : {};
    } catch {
      // A corrupt token file must not be fatal: treat it as "not logged in".
      return {};
    }
  }

  #entry(): StoredEntry {
    return this.#readStore()[this.#serverUrl] ?? {};
  }

  #patch(changes: Partial<StoredEntry>): void {
    const store = this.#readStore();
    store[this.#serverUrl] = { ...(store[this.#serverUrl] ?? {}), ...changes };
    mkdirSync(dirname(this.#file), { recursive: true });
    writeFileSync(this.#file, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
    try {
      chmodSync(this.#file, 0o600);
    } catch {
      // Best effort; some filesystems (and Windows) will not have it.
    }
  }

  // ------------------------------------------------- OAuthClientProvider

  get redirectUrl(): string {
    return this.#redirectUrl ?? `http://127.0.0.1:${this.#port}/callback`;
  }

  get callbackPort(): number {
    return this.#port;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: 'ShopDeck order confirmation dashboard',
      redirect_uris: redirectUris(this.#redirectUrl),
      // Exactly what ShopDeck advertises in grant_types_supported. Asking for
      // refresh_token as well risks invalid_client_metadata from a strict
      // server; if it issues one anyway, the SDK will still use it.
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      ...(this.#scope ? { scope: this.#scope } : {}),
    };
  }

  state(): string {
    const state = randomBytes(16).toString('hex');
    this.#patch({ state });
    return state;
  }

  /** Lets the callback server reject a response carrying someone else's state. */
  expectedState(): string | undefined {
    return this.#entry().state;
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    return this.#entry().clientInformation;
  }

  saveClientInformation(clientInformation: OAuthClientInformationMixed): void {
    this.#patch({ clientInformation: clientInformation as OAuthClientInformationFull });
  }

  tokens(): OAuthTokens | undefined {
    return this.#entry().tokens;
  }

  saveTokens(tokens: OAuthTokens): void {
    this.#patch({ tokens, authorisedAt: new Date().toISOString() });
  }

  saveCodeVerifier(codeVerifier: string): void {
    this.#patch({ codeVerifier });
  }

  codeVerifier(): string {
    const verifier = this.#entry().codeVerifier;
    if (!verifier) {
      throw new Error(
        'No PKCE code verifier stored. Start the login again with `npm run login`.',
      );
    }
    return verifier;
  }

  async redirectToAuthorization(authorizationUrl: URL): Promise<void> {
    this.authorizationUrl = authorizationUrl;
    await this.#onAuthorizationUrl?.(authorizationUrl);
  }

  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): void {
    if (scope === 'all') {
      const store = this.#readStore();
      delete store[this.#serverUrl];
      writeFileSync(this.#file, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
      return;
    }
    if (scope === 'tokens') this.#patch({ tokens: undefined });
    if (scope === 'client') this.#patch({ clientInformation: undefined });
    if (scope === 'verifier') this.#patch({ codeVerifier: undefined });
  }

  // ----------------------------------------------------------- reporting

  /** Whether a usable grant is already stored. Never returns the token. */
  describe(): { loggedIn: boolean; registered: boolean; authorisedAt?: string; file: string } {
    const entry = this.#entry();
    return {
      loggedIn: Boolean(entry.tokens?.access_token),
      registered: Boolean(entry.clientInformation?.client_id),
      ...(entry.authorisedAt ? { authorisedAt: entry.authorisedAt } : {}),
      file: this.#file.replace(`${process.cwd()}/`, ''),
    };
  }
}

/**
 * Whether a usable grant is stored, without constructing a provider.
 *
 * Used to decide mock vs live automatically: the dashboard shows sample data
 * until ShopDeck is connected, then switches by itself.
 */
export function hasStoredGrant(serverUrl?: string, tokenFile?: string): boolean {
  const file = resolve(tokenFile ?? DEFAULT_TOKEN_FILE);
  if (!existsSync(file)) return false;
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return false;
    const store = parsed as Record<string, { tokens?: { access_token?: string } }>;
    const entries = serverUrl ? [store[serverUrl]] : Object.values(store);
    return entries.some((entry) => Boolean(entry?.tokens?.access_token));
  } catch {
    return false;
  }
}
