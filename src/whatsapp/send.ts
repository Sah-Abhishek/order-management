/**
 * Sending one order's product media.
 *
 * The rules here exist because Baileys is an unofficial client and WhatsApp
 * bans accounts that behave like software. In rough order of how much they
 * matter:
 *
 *   - never send twice. Enforced in the database, not here, so a redelivered
 *     webhook and a double-click cannot both get through;
 *   - never send to a number that is not on WhatsApp;
 *   - only inside calling hours - a video at 3am reads as a bot even to a
 *     customer who wanted it;
 *   - pace it. A human uploading four videos takes tens of seconds, not 200ms,
 *     and shows as "typing" in between.
 *
 * None of this makes an unofficial client safe. It makes it unremarkable,
 * which is the most that can be done from this side.
 */
import { readFileSync } from 'node:fs';

import type { WASocket } from 'baileys';

import { caption, mediaPath, type Bundle } from '../products/catalogue';
import { isOnWhatsApp, toJid, WhatsAppError } from './client';

/** Gap between two media in the same bundle. */
const BETWEEN_MEDIA_MS = [4_000, 9_000] as const;
/** Gap between two bundles for the same customer. */
export const BETWEEN_BUNDLES_MS = [12_000, 20_000] as const;
/** Gap between two customers in a batch. */
export const BETWEEN_ORDERS_MS = [45_000, 90_000] as const;

export function jitter([low, high]: readonly [number, number]): number {
  return Math.round(low + Math.random() * (high - low));
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Calling hours, in the seller's timezone. Same window the voice agent uses:
 * if it is too early to ring someone, it is too early to send them a video.
 */
export function withinSendingHours(now = new Date()): { ok: boolean; hour: number } {
  const timezone = process.env.SELLER_TIMEZONE?.trim() || 'Asia/Kolkata';
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: 'numeric', hour12: false }).format(now),
  );
  return { ok: hour >= 9 && hour < 21, hour };
}

export interface SendResult {
  productKey: string;
  mediaCount: number;
  messageIds: string[];
}

/**
 * Sends one bundle to one number. Assumes the caller has already checked the
 * database, the hour, and the dry-run flag - this function always sends.
 */
export async function sendBundle(sock: WASocket, waNumber: string, bundle: Bundle): Promise<SendResult> {
  if (!(await isOnWhatsApp(sock, waNumber))) {
    throw new WhatsAppError(`${waNumber} is not on WhatsApp.`);
  }

  const jid = toJid(waNumber);
  const messageIds: string[] = [];
  const text = caption(bundle);

  for (const [index, item] of bundle.media.entries()) {
    if (index > 0) {
      await sock.sendPresenceUpdate('composing', jid);
      await sleep(jitter(BETWEEN_MEDIA_MS));
    }

    const bytes = readFileSync(mediaPath(bundle, item));
    // The caption rides on the first item only. Repeating it under every
    // video is the single most bot-looking thing this could do.
    const content =
      item.kind === 'video'
        ? { video: bytes, caption: index === 0 ? text : undefined, mimetype: 'video/mp4' }
        : { image: bytes, caption: index === 0 ? text : undefined };

    const sent = await sock.sendMessage(jid, content);
    if (sent?.key?.id) messageIds.push(sent.key.id);
  }

  await sock.sendPresenceUpdate('paused', jid);
  return { productKey: bundle.key, mediaCount: bundle.media.length, messageIds };
}
