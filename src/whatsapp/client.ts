/**
 * The WhatsApp connection, over Baileys.
 *
 * Baileys is an unofficial client: it drives the same WhatsApp Web protocol a
 * browser would, logged in by scanning a QR from the seller's own phone. That
 * has two consequences this file is built around.
 *
 *   1. The session is the login. auth/ holds the real credentials for the
 *      seller's WhatsApp account - anyone with that folder can send as them.
 *      It is created 0700, gitignored, and never logged.
 *
 *   2. WhatsApp bans accounts that behave like software. Everything that makes
 *      this look less like a bot lives in send.ts (pacing, typing, ordering);
 *      this file only owns the socket.
 *
 * Connecting is deliberately explicit - nothing opens a socket on import.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  type WASocket,
} from 'baileys';
import qrcode from 'qrcode-terminal';

export const AUTH_DIR = process.env.WHATSAPP_AUTH_DIR?.trim() || join(process.cwd(), 'data', 'whatsapp-auth');

export class WhatsAppError extends Error {
  override name = 'WhatsAppError';
}

export interface Connection {
  sock: WASocket;
  /** The seller's own number, as WhatsApp reports it. */
  me: string;
  close: () => Promise<void>;
}

/** Baileys logs at debug by default and it is deafening. */
const QUIET_LOGGER = {
  level: 'silent' as const,
  child: () => QUIET_LOGGER,
  trace: () => {},
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  fatal: () => {},
};

export interface ConnectOptions {
  /**
   * Show a QR to scan when there is no stored session.
   *
   * False everywhere except `wa:login`: an unattended sender that pauses to
   * print a QR nobody is watching is just a hang, and it should fail loudly
   * instead.
   */
  allowQr?: boolean;
  /** How long to wait for the connection to open. */
  timeoutMs?: number;
}

/**
 * Opens a connection, reusing the stored session when there is one.
 *
 * Resolves only once WhatsApp has accepted the login, so a caller that gets a
 * Connection back can send immediately.
 */
export async function connect(options: ConnectOptions = {}): Promise<Connection> {
  const { allowQr = false, timeoutMs = 60_000 } = options;

  mkdirSync(AUTH_DIR, { recursive: true, mode: 0o700 });
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    logger: QUIET_LOGGER,
    // Identifies the session in the seller's "Linked devices" list, so they
    // can see what it is and revoke it without guessing.
    browser: Browsers.appropriate('India Meets India order desk'),
    // We send; we do not read the seller's inbox.
    syncFullHistory: false,
    markOnlineOnConnect: false,
  });

  sock.ev.on('creds.update', saveCreds);

  return await new Promise<Connection>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      void sock.end(undefined);
      reject(new WhatsAppError(`WhatsApp did not connect within ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    sock.ev.on('connection.update', (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        if (!allowQr) {
          finish(() => {
            void sock.end(undefined);
            reject(
              new WhatsAppError(
                'No WhatsApp session. Run `npm run wa:login` and scan the QR with the seller phone first.',
              ),
            );
          });
          return;
        }
        console.log('\nScan this with WhatsApp on the seller phone:');
        console.log('  Settings -> Linked devices -> Link a device\n');
        qrcode.generate(qr, { small: true });
        console.log('\nThe code refreshes every 20s until you scan it.');
      }

      if (connection === 'open') {
        const me = sock.user?.id?.split(':')[0] ?? 'unknown';
        finish(() =>
          resolve({
            sock,
            me,
            close: async () => {
              await sock.end(undefined);
            },
          }),
        );
      }

      if (connection === 'close') {
        const status = (lastDisconnect?.error as { output?: { statusCode?: number } })?.output?.statusCode;

        // The session was revoked on the phone, or WhatsApp rejected it. The
        // stored folder is now useless; say so rather than retrying forever.
        if (status === DisconnectReason.loggedOut) {
          finish(() =>
            reject(
              new WhatsAppError(
                `Logged out by WhatsApp. Delete ${AUTH_DIR} and run \`npm run wa:login\` to link again.`,
              ),
            ),
          );
          return;
        }
        finish(() =>
          reject(new WhatsAppError(`WhatsApp closed the connection (status ${status ?? 'unknown'}).`)),
        );
      }
    });
  });
}

/** True when a session already exists on disk, without opening a socket. */
export function hasSession(): boolean {
  try {
    const { readFileSync } = require('node:fs') as typeof import('node:fs');
    readFileSync(join(AUTH_DIR, 'creds.json'), 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * Normalises an Indian mobile number to the bare international digits
 * Baileys wants (no +, no spaces): 9876543210 -> 919876543210.
 *
 * Returns null rather than guessing when it is not a number we can dial.
 */
export function toWaNumber(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10 && /^[6-9]/.test(digits)) return `91${digits}`;
  if (digits.length === 12 && digits.startsWith('91') && /^[6-9]/.test(digits.slice(2))) return digits;
  if (digits.length === 13 && digits.startsWith('091')) return digits.slice(1);
  return null;
}

/**
 * Asks WhatsApp whether a number is actually on WhatsApp.
 *
 * Worth the round trip: sending to a number with no account is one of the
 * patterns that gets an unofficial client flagged.
 */
export async function isOnWhatsApp(sock: WASocket, waNumber: string): Promise<boolean> {
  const results = await sock.onWhatsApp(waNumber);
  return Boolean(results?.[0]?.exists);
}

/** The JID to address a one-to-one message to. */
export function toJid(waNumber: string): string {
  return `${waNumber}@s.whatsapp.net`;
}
