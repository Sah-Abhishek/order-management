/**
 * Sends product media over WhatsApp, from the terminal.
 *
 *   npm run wa:login                                  # link the seller phone, once
 *   npm run wa:send -- --order=<id>                   # dry run: what would go, to whom
 *   npm run wa:send -- --order=<id> --confirm         # actually send
 *   npm run wa:send -- --order=<id> --to=+919000000000 --confirm   # send to YOUR phone
 *   npm run wa:send -- --pending                      # dry run over the whole queue
 *   npm run wa:send -- --pending --confirm --limit=5  # send to the first 5
 *   npm run wa:send -- --order=<id> --confirm --force # re-send one already sent
 *   npm run wa:watch                                  # the live trigger: send on confirmation
 *
 * Dry run is the default, for the same reason it is in call.ts: the first
 * real send goes to a real customer. --to redirects to a number you choose
 * while keeping everything else identical, which is how to test the chain
 * end to end without anyone's phone buzzing.
 */
import process from 'node:process';

import { getRepo, getWhatsAppRepo } from './db/index';
import type { OrderRow } from './db/orders-repo';
import { bundlesForOrder, matchTitle, productTitles, readiness, type Bundle } from './products/catalogue';
import { connect, hasSession, toWaNumber, WhatsAppError, AUTH_DIR } from './whatsapp/client';
import {
  BETWEEN_BUNDLES_MS,
  BETWEEN_ORDERS_MS,
  jitter,
  sendBundle,
  sleep,
  withinSendingHours,
} from './whatsapp/send';

/**
 * Most bundles this run will send before stopping.
 *
 * An unofficial client that sends 200 videos in an evening is an unofficial
 * client that gets banned by morning. The cap is per run, deliberately low,
 * and meant to be raised only once the account has a history of sending.
 */
const DEFAULT_DAILY_CAP = 40;

function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}
function value(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

async function login(): Promise<void> {
  if (hasSession()) {
    console.log(`A session already exists in ${AUTH_DIR}.`);
    console.log('Checking it is still good...');
  }
  const connection = await connect({ allowQr: true, timeoutMs: 180_000 });
  console.log(`\nLinked. Sending as +${connection.me}.`);
  console.log(`Session stored in ${AUTH_DIR} - treat that folder as a password.`);
  console.log('Unlink any time from the phone: Settings -> Linked devices.');
  await connection.close();
}

interface Plan {
  order: OrderRow;
  waNumber: string | null;
  bundles: Bundle[];
  /** Already sent, so excluded from bundles. */
  alreadySent: string[];
  /** Matched a product, but that product has no confirmed caption yet. */
  notReady: string[];
  /** Titles that matched no product. */
  skipped: string[];
  problems: string[];
}

function planFor(order: OrderRow, force: boolean, override?: string): Plan {
  const repo = getWhatsAppRepo();
  const raw = JSON.parse(order.raw_json) as unknown;
  const { bundles, skipped } = bundlesForOrder(raw);

  const target = override ?? order.whatsapp_number ?? order.customer_phone;
  const waNumber = toWaNumber(target);

  const alreadySent: string[] = [];
  const notReady: string[] = [];
  const toSend: Bundle[] = [];
  for (const bundle of bundles) {
    if (!force && repo.alreadySent(order.order_id, bundle.key)) {
      alreadySent.push(bundle.key);
      continue;
    }
    // A product whose caption nobody has confirmed is never sent, not even
    // with --force. --force is for re-sending, not for sending something wrong.
    const ready = readiness(bundle);
    if (!ready.ready) {
      notReady.push(`${bundle.label}: ${ready.reason}`);
      continue;
    }
    toSend.push(bundle);
  }

  const problems: string[] = [];
  if (!waNumber) problems.push(`no dialable number (got ${JSON.stringify(target ?? null)})`);
  if (toSend.length === 0 && alreadySent.length === 0 && notReady.length === 0) {
    problems.push('no product media matches this order');
  }

  return {
    order,
    waNumber,
    bundles: toSend,
    alreadySent,
    notReady,
    skipped: skipped.map((s) => s.title.trim()),
    problems,
  };
}

function describe(plan: Plan): void {
  const { order } = plan;
  const titles = productTitles(JSON.parse(order.raw_json));
  console.log(`\n${order.order_number ?? order.order_id}  ${order.customer_name ?? '(no name)'}`);
  console.log(`  status     ${order.confirmation_status} / ${order.status ?? '-'}  ${order.payment_mode ?? ''}`);
  console.log(`  ordered    ${titles.map((t) => t.trim()).join(' | ') || '(nothing)'}`);
  console.log(`  to         ${plan.waNumber ? `+${plan.waNumber}` : '(unsendable)'}`);
  for (const bundle of plan.bundles) {
    console.log(`  SEND       ${bundle.label} - ${bundle.media.length} files`);
  }
  for (const key of plan.alreadySent) console.log(`  already    ${key} (use --force to re-send)`);
  for (const held of plan.notReady) console.log(`  HELD BACK  ${held}`);
  for (const title of plan.skipped) console.log(`  no media   ${title} -> ${matchTitle(title).matched ? '' : (matchTitle(title) as { reason: string }).reason}`);
  for (const problem of plan.problems) console.log(`  PROBLEM    ${problem}`);
}

async function send(): Promise<void> {
  const confirm = flag('confirm');
  const force = flag('force');
  const override = value('to');
  const limit = Number(value('limit') ?? '0') || Infinity;
  const cap = Number(value('cap') ?? '0') || DEFAULT_DAILY_CAP;
  const repo = getRepo();
  const waRepo = getWhatsAppRepo();

  if (override !== undefined && toWaNumber(override) === null) {
    console.error(`--to=${override} is not a number I can send to. Use +91 followed by 10 digits.`);
    process.exitCode = 2;
    return;
  }

  // ---- pick the orders -----------------------------------------------------
  let orders: OrderRow[];
  const orderId = value('order');
  if (orderId) {
    const order = repo.getOrder(orderId);
    if (!order) {
      console.error(`No order ${orderId} in this database.`);
      process.exitCode = 2;
      return;
    }
    orders = [order];
  } else if (flag('pending')) {
    orders = repo.listOrders({ confirmationStatus: 'confirmed' }, 500);
    if (orders.length === 0) {
      console.log('No confirmed orders are waiting for media.');
      return;
    }
  } else {
    console.error('Give an order: --order=<id>, or --pending for every confirmed order.');
    process.exitCode = 2;
    return;
  }

  // ---- plan ----------------------------------------------------------------
  const plans = orders.map((order) => planFor(order, force, override));
  const sendable = plans.filter((p) => p.waNumber && p.bundles.length > 0).slice(0, limit);
  const bundleCount = sendable.reduce((sum, p) => sum + p.bundles.length, 0);

  for (const plan of plans.slice(0, Number.isFinite(limit) ? limit + 10 : 50)) describe(plan);

  console.log(
    `\n${'-'.repeat(60)}\n` +
      `${plans.length} order(s) examined, ${sendable.length} sendable, ${bundleCount} bundle(s).`,
  );

  if (sendable.length === 0) {
    console.log('Nothing to send.');
    return;
  }

  const hours = withinSendingHours();
  if (!hours.ok) {
    console.log(`\nIt is ${hours.hour}:00 for the seller. Sending window is 09:00-21:00.`);
    if (confirm && !flag('force-hours')) {
      console.error('Refusing to send outside the window. Pass --force-hours to override.');
      process.exitCode = 3;
      return;
    }
  }

  const sentToday = waRepo.sentSince(new Date(Date.now() - 24 * 3600_000).toISOString());
  if (sentToday + bundleCount > cap) {
    console.log(`\n${sentToday} bundle(s) sent in the last 24h; cap is ${cap}.`);
    if (confirm) {
      console.error(`This run would exceed it. Raise with --cap=<n> if that is deliberate.`);
      process.exitCode = 3;
      return;
    }
  }

  if (!confirm) {
    console.log('\nDry run. Nothing was sent. Add --confirm to send for real.');
    if (!hasSession()) console.log('Note: no WhatsApp session yet either - run `npm run wa:login` first.');
    return;
  }

  // ---- send ----------------------------------------------------------------
  console.log('\nConnecting to WhatsApp...');
  const connection = await connect({ allowQr: false });
  console.log(`Connected as +${connection.me}.\n`);

  let result: { ok: number; failed: number };
  try {
    result = await deliver(connection, sendable, force);
  } finally {
    await connection.close();
  }

  console.log(`\n${result.ok} bundle(s) sent, ${result.failed} failed.`);
  if (result.failed > 0) process.exitCode = 1;
}

/**
 * Sends a batch down an open connection. Shared by the one-shot run and the
 * watcher, so the pacing and the logging cannot drift between them.
 */
async function deliver(
  connection: Awaited<ReturnType<typeof connect>>,
  plans: Plan[],
  force: boolean,
): Promise<{ ok: number; failed: number }> {
  const waRepo = getWhatsAppRepo();
  let ok = 0;
  let failed = 0;

  for (const [index, plan] of plans.entries()) {
    if (index > 0) {
      const wait = jitter(BETWEEN_ORDERS_MS);
      console.log(`  ...waiting ${Math.round(wait / 1000)}s before the next customer`);
      await sleep(wait);
    }
    const label = plan.order.order_number ?? plan.order.order_id;

    for (const [bundleIndex, bundle] of plan.bundles.entries()) {
      if (bundleIndex > 0) await sleep(jitter(BETWEEN_BUNDLES_MS));
      if (force) waRepo.forget(plan.order.order_id, bundle.key);

      const title = productTitles(JSON.parse(plan.order.raw_json))[0]?.trim() ?? null;
      try {
        const result = await sendBundle(connection.sock, plan.waNumber!, bundle);
        waRepo.record({
          orderId: plan.order.order_id,
          productKey: bundle.key,
          productTitle: title,
          toNumber: plan.waNumber!,
          status: 'sent',
          mediaCount: result.mediaCount,
          messageIds: result.messageIds,
        });
        ok++;
        console.log(`  sent  ${label}  ${bundle.label}  (${result.mediaCount} files) -> +${plan.waNumber}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        waRepo.record({
          orderId: plan.order.order_id,
          productKey: bundle.key,
          productTitle: title,
          toNumber: plan.waNumber!,
          status: 'failed',
          error: message,
        });
        failed++;
        console.error(`  FAIL  ${label}  ${bundle.label}: ${message}`);
      }
    }
  }
  return { ok, failed };
}

/**
 * Watches for orders that have just been confirmed, and sends their media.
 *
 *   npm run wa:watch
 *
 * This is the "after the confirmation call" trigger. It deliberately polls the
 * database rather than hooking the console action or the Sarvam webhook,
 * because sending a bundle takes a minute of deliberate pacing and neither a
 * button press nor a webhook reply should wait on it. Polling also means both
 * paths to 'confirmed' - the human console and the voice agent - are covered
 * by one piece of code that cannot drift from either.
 *
 * The connection is opened once and held: reconnecting every pass is itself
 * one of the patterns that gets an unofficial client flagged.
 */
async function watch(): Promise<void> {
  const intervalSeconds = Number(value('interval') ?? '60') || 60;
  const cap = Number(value('cap') ?? '0') || DEFAULT_DAILY_CAP;
  const repo = getRepo();
  const waRepo = getWhatsAppRepo();

  if (!flag('confirm')) {
    console.error('wa:watch sends for real. Pass --confirm to start it.');
    process.exitCode = 2;
    return;
  }

  console.log('Connecting to WhatsApp...');
  const connection = await connect({ allowQr: false });
  console.log(`Connected as +${connection.me}.`);
  console.log(`Watching for confirmed orders every ${intervalSeconds}s. Ctrl+C to stop.\n`);

  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    console.log('\nStopping after the current pass.');
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  try {
    while (!stopping) {
      const hours = withinSendingHours();
      if (!hours.ok) {
        console.log(`[${new Date().toLocaleTimeString()}] ${hours.hour}:00 - outside 09:00-21:00, holding.`);
      } else {
        const confirmed = repo.listOrders({ confirmationStatus: 'confirmed' }, 500);
        const plans = confirmed
          .map((order) => planFor(order, false))
          .filter((plan) => plan.waNumber && plan.bundles.length > 0);

        const sentToday = waRepo.sentSince(new Date(Date.now() - 24 * 3600_000).toISOString());
        const room = Math.max(0, cap - sentToday);
        const batch = plans.slice(0, room);

        if (plans.length > room) {
          console.log(`[${new Date().toLocaleTimeString()}] cap reached (${sentToday}/${cap} in 24h), holding ${plans.length - room}.`);
        }
        if (batch.length > 0) {
          console.log(`[${new Date().toLocaleTimeString()}] ${batch.length} order(s) to send.`);
          const result = await deliver(connection, batch, false);
          console.log(`  pass done: ${result.ok} sent, ${result.failed} failed.`);
        }
      }

      if (stopping) break;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, intervalSeconds * 1000);
        const cancel = () => {
          clearTimeout(timer);
          resolve();
        };
        process.once('SIGINT', cancel);
        process.once('SIGTERM', cancel);
      });
    }
  } finally {
    await connection.close();
    console.log('Stopped.');
  }
}

async function main(): Promise<void> {
  try {
    if (flag('login')) await login();
    else if (flag('watch')) await watch();
    else await send();
  } catch (error) {
    if (error instanceof WhatsAppError) {
      console.error(`\n${error.message}`);
      process.exitCode = 2;
      return;
    }
    throw error;
  }
}

await main();
