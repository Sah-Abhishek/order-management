/**
 * Puts one test order in the database, to exercise the WhatsApp send on a
 * phone you control.
 *
 *   npm run test-order -- --name=Tanishq --phone=+919000000000 --product=sound_gun
 *   npm run test-order -- --list                 # what is already seeded
 *   npm run test-order -- --remove               # take them all out again
 *
 * It writes a real row, carrying a real product title copied from a real
 * order, so the catalogue matches it exactly the way it matches a customer.
 * The only things that are not real are the name and number, which are yours.
 *
 * Two deliberate choices keep it out of the way of actual business:
 *
 *   - the id is prefixed TEST-, and --remove deletes exactly those rows, so
 *     cleaning up can never touch a synced order;
 *   - it is written straight to 'confirmed', so it never appears in the call
 *     queue and nobody rings it thinking it is a customer. 'confirmed' is
 *     also the state wa:watch sends on, which is the point.
 *
 * Sync will not overwrite or remove it: upsert only touches ids ShopDeck
 * returns, and ShopDeck has never heard of TEST-.
 */
import process from 'node:process';

import { loadDbConfig } from './config';
import { openDb } from './db/schema';
import { toSellerDate } from './dates';
import { BUNDLES, type ProductKey } from './products/catalogue';
import { toWaNumber } from './whatsapp/client';

/**
 * The exact titles ShopDeck uses, copied from the live orders, with the price
 * each one actually sold at. Using anything else would test a string that no
 * customer will ever have.
 */
const REAL_PRODUCTS: Record<ProductKey, { title: string; price: number }> = {
  sound_gun: {
    title: 'Spartan Sound Cork Gun – Action-Packed Play Toy with Powerful Sound & Durable Build',
    price: 1999,
  },
  classic_sound_set: { title: 'Classic Metal Sound Cork Toy Pistol Set ', price: 2499 },
  air_pistol: { title: 'Balloon Bursting Metal Air Pistol  ', price: 2999 },
  air_rifle: { title: 'Balloon Bursting Wooden and Metal Rifle 3 ft', price: 5999 },
  decorative_rifle: { title: 'Decorative Showpiece Rifle 4 ft', price: 2999 },
};

function value(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}
function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

const db = openDb(loadDbConfig().dbPath);

if (flag('list')) {
  const rows = db
    .prepare(
      `SELECT order_id, order_number, customer_name, customer_phone, total_amount, confirmation_status
         FROM orders WHERE order_id LIKE 'TEST-%' ORDER BY created_at`,
    )
    .all() as unknown as Array<Record<string, string | number>>;
  if (rows.length === 0) console.log('No test orders.');
  for (const row of rows) {
    console.log(
      `${row.order_number}  ${row.customer_name}  ${row.customer_phone}  Rs${row.total_amount}  ${row.confirmation_status}`,
    );
  }
  process.exit(0);
}

if (flag('remove')) {
  // Send log first: it has a foreign key onto orders.
  const sends = db.prepare(`DELETE FROM whatsapp_sends WHERE order_id LIKE 'TEST-%'`).run();
  const orders = db.prepare(`DELETE FROM orders WHERE order_id LIKE 'TEST-%'`).run();
  console.log(`Removed ${Number(orders.changes)} test order(s) and ${Number(sends.changes)} send log row(s).`);
  process.exit(0);
}

// ---- create ----------------------------------------------------------------
const name = value('name');
const phone = value('phone');
const productKey = (value('product') ?? 'sound_gun') as ProductKey;

if (!name || !phone) {
  console.error('Usage: npm run test-order -- --name=<name> --phone=+919xxxxxxxxx [--product=<key>]');
  console.error(`Products: ${Object.keys(REAL_PRODUCTS).join(', ')}`);
  process.exit(2);
}
if (!(productKey in REAL_PRODUCTS)) {
  console.error(`Unknown product "${productKey}". One of: ${Object.keys(REAL_PRODUCTS).join(', ')}`);
  process.exit(2);
}

const waNumber = toWaNumber(phone);
if (!waNumber) {
  console.error(`${phone} is not a number I can send to. Use +91 followed by 10 digits.`);
  process.exit(2);
}

const product = REAL_PRODUCTS[productKey];
const now = new Date().toISOString();
const orderId = `TEST-${Date.now()}`;
const orderNumber = `TEST-${String(Date.now()).slice(-6)}`;

// The same shape sync writes, so nothing downstream can tell the difference.
const raw = {
  order_id: orderId,
  created_at: now,
  updated_at: now,
  status: 'created',
  customer_status: 'confirmed',
  payment_mode: 'COD',
  payment_status: 'pending',
  customer_name: name,
  customer_phone: `+${waNumber}`,
  city: 'Test',
  state: 'Test',
  pincode: '000000',
  address_house: '-',
  address_line: 'Test order, not a real delivery',
  awb_no: null,
  shopdeck_call_status: null,
  duplicate_flag: 0,
  items: 1,
  products: product.title,
  total_amount: product.price,
  items_value: product.price,
  cod_charge: 0,
  delivery_fees: 0,
  prepaid_amount: 0,
  coupon_code: null,
  platform: 'test',
  expected_delivery_date: null,
  delivered_at: null,
  cancelled_at: null,
  cancellation_reason: null,
  rto_initiated_at: null,
};

db.prepare(
  `INSERT INTO orders (
     order_id, order_number, created_at, order_date, status, payment_mode, payment_status,
     total_amount, currency, customer_name, customer_phone, city, state, item_count,
     raw_json, source_tool, first_seen_at, last_synced_at, whatsapp_number,
     confirmation_status, call_outcome, notes, updated_at
   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
).run(
  orderId,
  orderNumber,
  now,
  toSellerDate(now),
  'created',
  'COD',
  'pending',
  product.price,
  'INR',
  `${name} (TEST)`,
  `+${waNumber}`,
  'Test',
  'Test',
  1,
  JSON.stringify(raw),
  'test-order',
  now,
  now,
  `+${waNumber}`,
  // Straight to confirmed: keeps it out of the call queue, and it is the
  // state wa:watch sends on.
  'confirmed',
  'confirmed',
  'Seeded by npm run test-order. Not a real customer.',
  now,
);

console.log(`Created ${orderNumber}`);
console.log(`  customer  ${name} (TEST)`);
console.log(`  phone     +${waNumber}`);
console.log(`  product   ${product.title.trim()}  (Rs ${product.price})`);
console.log(`  media     ${BUNDLES[productKey].label} - ${BUNDLES[productKey].media.length} files`);
console.log(`  status    confirmed (not in the call queue)`);
console.log(`\nDry run it:   npm run wa:send -- --order=${orderId}`);
console.log(`Send it:      npm run wa:send -- --order=${orderId} --confirm`);
console.log(`Clean up:     npm run test-order -- --remove`);
