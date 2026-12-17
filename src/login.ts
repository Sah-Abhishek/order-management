/**
 * One-time browser login against ShopDeck's MCP server.
 *
 *   npm run login            authorise this machine
 *   npm run login -- --status    is a grant stored?
 *   npm run login -- --logout    forget it
 *
 * ShopDeck supports only the authorization_code grant, so a person must approve
 * the connection in a browser once. This script registers our client (DCR),
 * opens the consent page, catches the redirect on 127.0.0.1, exchanges the code
 * for tokens and stores them. Nothing here types a password: you do that on
 * ShopDeck's own page.
 */

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import process from 'node:process';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { ConfigError, loadConfig } from './config';
import { FileOAuthProvider } from './oauth-provider';

const CLIENT_INFO = { name: 'shopdeck-order-confirmation', version: '1.0.0' };

function log(message: string): void {
  process.stdout.write(`${message}\n`);
}

/** Waits for ShopDeck to redirect back, and hands over the authorization code. */
function waitForCallback(
  port: number,
  expectedState: string | undefined,
): { promise: Promise<string>; close: () => void } {
  let settle: ((code: string) => void) | undefined;
  let fail: ((error: Error) => void) | undefined;

  const promise = new Promise<string>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });

  const reply = (res: import('node:http').ServerResponse, title: string, body: string): void => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
        '<body style="font:16px system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem">' +
        `<h1 style="font-size:1.25rem">${title}</h1><p>${body}</p></body>`,
    );
  };

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    if (url.pathname !== '/callback') {
      res.writeHead(404).end('not found');
      return;
    }

    const error = url.searchParams.get('error');
    if (error) {
      const description = url.searchParams.get('error_description') ?? '';
      reply(res, 'Authorisation refused', 'You can close this tab and try again in the terminal.');
      fail?.(new Error(`ShopDeck refused the authorisation: ${error}${description ? ` — ${description}` : ''}`));
      return;
    }

    // Guards against a stray or forged redirect landing on this port.
    const state = url.searchParams.get('state');
    if (expectedState && state !== expectedState) {
      reply(res, 'Mismatched request', 'This redirect did not match the login that was started. Nothing was saved.');
      fail?.(new Error('OAuth state did not match the value this login sent. Nothing was saved.'));
      return;
    }

    const code = url.searchParams.get('code');
    if (!code) {
      reply(res, 'No authorisation code', 'ShopDeck redirected back without a code.');
      fail?.(new Error('ShopDeck redirected back without an authorization code.'));
      return;
    }

    reply(res, 'Connected to ShopDeck', 'You can close this tab and go back to the terminal.');
    settle?.(code);
  });

  server.on('error', (err) => fail?.(err as Error));
  server.listen(port, '127.0.0.1');

  return { promise, close: () => server.close() };
}

/** Best effort: the URL is printed too, so a headless machine still works. */
function openBrowser(url: string): void {
  const command =
    process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
  try {
    const child = spawn(command, [url], { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    // Printed below regardless.
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const wantsStatus = args.includes('--status');
  const wantsLogout = args.includes('--logout');

  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      log(`\nConfiguration problem:\n  ${error.message.split('\n').join('\n  ')}\n`);
      process.exitCode = 1;
      return;
    }
    throw error;
  }

  const provider = new FileOAuthProvider({
    serverUrl: config.url,
    ...(config.oauth?.scope ? { scope: config.oauth.scope } : {}),
  });

  if (wantsLogout) {
    provider.invalidateCredentials('all');
    log(`Forgot the stored ShopDeck grant. Run \`npm run login\` to authorise again.`);
    return;
  }

  const status = provider.describe();
  if (wantsStatus) {
    log('');
    log(`  Server:     ${config.url}`);
    log(`  Token file: ${status.file}`);
    log(`  Registered: ${status.registered ? 'yes (dynamic client registration)' : 'no'}`);
    log(`  Logged in:  ${status.loggedIn ? `yes, since ${status.authorisedAt ?? 'unknown'}` : 'no'}`);
    log('');
    if (!status.loggedIn) process.exitCode = 1;
    return;
  }

  if (status.loggedIn) {
    log(`\nAlready authorised (since ${status.authorisedAt ?? 'unknown'}).`);
    log('To start again: npm run login -- --logout\n');
    return;
  }

  log('');
  log(`Connecting to ${config.url}`);
  log('ShopDeck uses OAuth, so this needs one approval in your browser.');
  log('');

  const state = provider.state();
  const callback = waitForCallback(provider.callbackPort, state);

  try {
    // The first connect is expected to fail: it triggers discovery, dynamic
    // client registration and the redirect we are about to catch.
    const probe = new Client(CLIENT_INFO, { capabilities: {} });
    const probeTransport = new StreamableHTTPClientTransport(new URL(config.url), {
      authProvider: provider,
    });
    await probe.connect(probeTransport).catch(() => undefined);

    const authUrl = provider.authorizationUrl;
    if (!authUrl) {
      throw new Error(
        'ShopDeck did not send us to an authorisation page. ' +
          'Check SHOPDECK_MCP_URL, or run `npm run login -- --logout` and try again.',
      );
    }

    log('Opening your browser. If nothing happens, paste this in yourself:');
    log('');
    log(`  ${authUrl.toString()}`);
    log('');
    log(`Waiting for the redirect on ${provider.redirectUrl} …`);
    openBrowser(authUrl.toString());

    const timeout = setTimeout(
      () => {
        log('\nStill waiting. The login expires in a few minutes — Ctrl+C to give up.');
      },
      2 * 60 * 1000,
    ).unref();

    const code = await callback.promise;
    clearTimeout(timeout);
    log('Got the authorisation code. Exchanging it for a token …');

    await probeTransport.finishAuth(code);

    // Fresh transport: the probe one is spent.
    const client = new Client(CLIENT_INFO, { capabilities: {} });
    const transport = new StreamableHTTPClientTransport(new URL(config.url), {
      authProvider: provider,
    });
    await client.connect(transport);
    const tools = await client.listTools();
    await client.close();

    log('');
    log(`Connected. ShopDeck exposes ${tools.tools.length} tool(s):`);
    for (const tool of tools.tools.slice(0, 12)) log(`  - ${tool.name}`);
    if (tools.tools.length > 12) log(`  … and ${tools.tools.length - 12} more`);
    log('');
    log(`Token stored in ${provider.describe().file} (chmod 600, gitignored).`);
    log('Next: npm run discover');
    log('');
  } finally {
    callback.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  log(`\nLogin failed: ${message}\n`);
  process.exitCode = 1;
});
