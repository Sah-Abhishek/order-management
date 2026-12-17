/**
 * Places one outbound call, from the terminal.
 *
 *   npm run call -- --next                      # dry run on the next queued order
 *   npm run call -- --order=<id>                # dry run on one order
 *   npm run call -- --order=<id> --confirm      # actually dial
 *   npm run call -- --order=<id> --confirm --force   # dial outside 9am-9pm IST
 *   npm run call -- --order=<id> --to=+919000000000  # ring YOUR phone instead
 *
 * --to redirects the call to a number you choose, keeping everything else
 * identical: same agent, same variables, same order_id on the webhook. It is
 * how you test the whole chain end to end without a customer's phone ringing
 * while the app id and connection id are still unproven.
 *
 * Dry run is the default on purpose. The first real call goes to a real person,
 * and a button anyone can mis-click is the wrong shape for that. The dry run
 * works with no Sarvam credentials at all - it prints the exact request with
 * placeholders - so the agent variables can be checked before an account exists.
 */
import process from 'node:process';

import { loadOutboundConfig, type OutboundConfig } from './config';
import { getRepo } from './db/index';
import { today } from './dates';
import { callVariables, callingHours, outboundBody, outboundUrl, placeCall, SarvamError, toE164 } from './sarvam';

const PLACEHOLDER: OutboundConfig = {
  apiKey: '<SARVAM_API_KEY>',
  orgId: '<SARVAM_ORG_ID>',
  workspaceId: '<SARVAM_WORKSPACE_ID>',
  appId: '<SARVAM_APP_ID>',
  appVersion: 1,
  connectionId: '<SARVAM_CONNECTION_ID>',
  agentPhoneNumber: '<SARVAM_AGENT_PHONE_NUMBER>',
};

function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}
function value(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

async function main(): Promise<void> {
  const confirm = flag('confirm');
  const force = flag('force');
  const repo = getRepo();

  // which order
  let orderId = value('order');
  if (!orderId && flag('next')) {
    const queue = repo.listOrders({ date: today(), confirmationStatus: 'pending' }, 500);
    orderId = queue[queue.length - 1]?.order_id; // oldest first, like the console
    if (!orderId) {
      console.log('Nothing is waiting to be called.');
      return;
    }
  }
  if (!orderId) {
    console.error('Give an order: --order=<id>, or --next for the one at the front of the queue.');
    process.exitCode = 2;
    return;
  }

  const order = repo.getOrder(orderId);
  if (!order) {
    console.error(`No order ${orderId} in this database.`);
    process.exitCode = 2;
    return;
  }

  // refuse before building anything, so a dry run shows the same refusals
  const problems: string[] = [];
  if (order.confirmation_status !== 'pending') {
    problems.push(`already settled as "${order.confirmation_status}" - nothing to confirm`);
  }
  const override = value('to');
  if (override !== undefined && toE164(override) === null) {
    console.error(`--to=${override} is not a number I can dial. Use +91 followed by 10 digits.`);
    process.exitCode = 2;
    return;
  }
  const phone = override !== undefined ? toE164(override) : toE164(order.customer_phone);
  if (!phone) {
    problems.push(`no usable phone number on the order (${order.customer_phone ?? 'blank'})`);
  }
  if (order.call_attempts >= 3) {
    problems.push(`${order.call_attempts} attempts already made - stop here and try WhatsApp`);
  }
  const hours = callingHours();
  if (!hours.allowed) {
    problems.push(
      `it is ${hours.istHour}:00 IST, outside the 9am-9pm commercial calling window` +
        (force ? ' (overridden with --force)' : ' - pass --force only if you have a reason'),
    );
  }

  const blocking = problems.filter((p) => !p.includes('--force'));
  const outbound = loadOutboundConfig();
  const config = outbound.ok ? outbound.config : PLACEHOLDER;
  const variables = callVariables(order);
  if (override !== undefined) variables['test_call'] = 'yes';

  console.log(`\n  ${order.customer_name ?? 'Customer'} · ${order.order_number ?? order.order_id}`);
  console.log(`  ${phone ?? 'no number'} · ₹${Math.round(order.total_amount ?? 0)} · ${variables.payment_mode}`);
  if (override !== undefined) {
    console.log(`  REDIRECTED: dialling ${phone} instead of the customer's number`);
  }
  console.log(`  attempts so far: ${order.call_attempts}\n`);

  // decoded so the dry run shows <SARVAM_ORG_ID> rather than %3C...%3E
  console.log(`  POST ${decodeURIComponent(outboundUrl(config))}`);
  console.log('  X-API-Key: ' + (outbound.ok ? '<set, not printed>' : '<SARVAM_API_KEY>'));
  console.log(
    JSON.stringify(outboundBody(config, { phone: phone ?? '<no number>', variables }), null, 2)
      .split('\n')
      .map((l) => '  ' + l)
      .join('\n'),
  );

  if (problems.length > 0) {
    console.log('\n  Problems:');
    for (const p of problems) console.log(`    - ${p}`);
  }

  if (!confirm) {
    console.log('\n  Dry run. Nothing was dialled. Add --confirm to place the call.\n');
    return;
  }

  if (!outbound.ok) {
    console.error(`\n  Cannot dial: .env is missing ${outbound.missing.join(', ')}\n`);
    process.exitCode = 1;
    return;
  }
  if (blocking.length > 0 || (!hours.allowed && !force)) {
    console.error('\n  Refusing to dial while the problems above stand.\n');
    process.exitCode = 1;
    return;
  }

  try {
    const { attemptId } = await placeCall(outbound.config, { phone: phone!, variables });
    console.log(`\n  Dialling. Sarvam attempt_id ${attemptId}`);
    console.log('  The outcome will arrive at /api/voice/outcome when the call ends.\n');
  } catch (error) {
    if (error instanceof SarvamError) {
      console.error(`\n  ${error.message}`);
      if (error.body) console.error(`  ${error.body}`);
    } else {
      console.error(`\n  ${error instanceof Error ? error.message : String(error)}`);
    }
    console.error('');
    process.exitCode = 1;
  }
}

void main();
