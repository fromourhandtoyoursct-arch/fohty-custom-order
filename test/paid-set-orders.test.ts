// A paid bag order's Ready to ship switch-off and the studio's "New paid order" email (#51 slice 3,
// src/lib/paid-set-orders.ts): signed payment.updated webhooks sent to the real route over the
// in-memory D1 (real migrations), with Square's order lookup and Resend stubbed, as
// test/tax-state-email.test.ts. Before the change a set on hand stayed "Ready to ship" after it sold,
// and the studio got no email for a paid bag order.
// Imports the loader hooks first, so it also runs alone with `node --test`; the source is
// imported after them, as static imports would resolve its extensionless imports before the hooks register.
import '../scripts/ts-hooks.mjs';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { memoryDb } from './helpers/memory-db.ts';

const { default: webhooks } = await import('../src/routes/webhooks-square.ts');
const { STUDIO_EMAIL } = await import('../src/lib/admin.ts');
const { setReady } = await import('../src/lib/ready-sets.ts');
const { shippingTiming } = await import('../src/lib/shipping-timing.ts');

const BUYER = 'buyer@example.test';
const RESEND = 'https://api.resend.com/emails';
const HOOK_URL = 'https://shop.test/api/webhooks/square';
const SIG_KEY = 'sig-key';
const orders: Record<string, object> = {};
let mails: { to: string[]; subject: string; html: string; text?: string }[] = [];
/** How many more studio sends Resend fails with a 500 (a Resend outage). */
let failStudioSends = 0;
let sql: DatabaseSync;
let env: Record<string, unknown>;
let eventSeq = 0;

const realFetch = globalThis.fetch;
const realLog = console.log;
const realWarn = console.warn;
before(() => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.href === RESEND) {
      const mail = JSON.parse(String(init?.body ?? '{}'));
      if (failStudioSends > 0 && mail.to.includes(STUDIO_EMAIL)) {
        failStudioSends--;
        return new Response('outage', { status: 500 });
      }
      mails.push(mail);
      return Response.json({ id: 'e1' });
    }
    const order = orders[decodeURIComponent(url.pathname.replace('/v2/orders/', ''))];
    // 404, not 5xx: squareFetch retries 5xx with backoff.
    return order ? Response.json({ order }) : new Response('not stubbed', { status: 404 });
  }) as typeof fetch;
  console.log = () => {};
  console.warn = () => {};
});
after(() => {
  globalThis.fetch = realFetch;
  console.log = realLog;
  console.warn = realWarn;
});

beforeEach(() => {
  mails = [];
  failStudioSends = 0;
  const m = memoryDb();
  sql = m.sql;
  env = {
    DB: m.db, RESEND_API_KEY: 'k', EMAIL_FROM: 'noreply@example.test', EMAIL_FROM_NAME: 'Test',
    SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't',
    SQUARE_WEBHOOK_SIGNATURE_KEY: SIG_KEY, WEBHOOK_NOTIFICATION_URL: HOOK_URL,
  };
});

type Line = { name: string; item: string; qty?: number; variation?: string };
const ADDRESS = { address_line_1: '12 Elm St', address_line_2: 'Apt 2', locality: 'Hartford', administrative_district_level_1: 'CT', postal_code: '06103' };

/** A bag order as createCheckoutLink makes it: set lines with fothy_item_id, then the shipping line. */
function bagOrder(orderId: string, lines: Line[], opts: { address?: object | null; shipping?: string } = {}) {
  sql.prepare(`INSERT INTO carts (id, email) VALUES (?, ?)`).run(`cart-${orderId}`, BUYER);
  sql.prepare(`INSERT INTO checkout_attempts (idempotency_key, cart_id, cart_version, square_order_id, status) VALUES (?, ?, 1, ?, 'created')`)
    .run(`key-${orderId}`, `cart-${orderId}`, orderId);
  const address = opts.address === undefined ? ADDRESS : opts.address;
  orders[orderId] = {
    id: orderId, total_money: { amount: 4598, currency: 'USD' },
    metadata: { fothy_shipping_method: 'standard' },
    line_items: [
      ...lines.map((l, i) => ({
        name: l.name, catalog_object_id: `VAR-${i}`, quantity: String(l.qty ?? 1), metadata: { fothy_item_id: l.item },
        ...(l.variation ? { variation_name: l.variation } : {}),
      })),
      { name: opts.shipping ?? 'Standard Shipping', quantity: '1' },
    ],
    fulfillments: [{ type: 'SHIPMENT', shipment_details: { recipient: { display_name: 'Ana Lopez', ...(address ? { address } : {}) } } }],
  };
}

/** POST a signed payment.updated COMPLETED, each with a new event id as Square's repeats have. */
async function paymentCompleted(orderId: string) {
  const body = JSON.stringify({
    type: 'payment.updated', event_id: `ev-${++eventSeq}`,
    data: { type: 'payment', id: `PAY-${orderId}`, object: { payment: { id: `PAY-${orderId}`, order_id: orderId, status: 'COMPLETED', buyer_email_address: BUYER } } },
  });
  const sig = createHmac('sha256', SIG_KEY).update(HOOK_URL + body).digest('base64');
  return webhooks.request('/api/webhooks/square', {
    method: 'POST', body, headers: { 'content-type': 'application/json', 'x-square-hmacsha256-signature': sig },
  }, env);
}

const studioOrderMails = () => mails.filter((m) => m.to.includes(STUDIO_EMAIL) && m.subject.startsWith('New paid order'));
const thankYous = () => mails.filter((m) => m.to.includes(BUYER));
const ready = (item: string) => sql.prepare(`SELECT ready FROM ready_sets WHERE item_id = ?`).get(item)?.ready;

// Catches: a set on hand sold twice. The first order must take it (READY, ready timing) and switch it
// off; the second order for the same set must read MAKE and get the made-to-order timing.
test('two paid orders for one ready set: the first is READY, the second MAKE, each thank-you with its timing', async () => {
  await setReady(env.DB as D1Database, 'I1', true);
  bagOrder('O-1', [{ name: 'Ruby Set', item: 'I1' }]);
  bagOrder('O-2', [{ name: 'Ruby Set', item: 'I1' }]);

  assert.equal((await paymentCompleted('O-1')).status, 200);
  assert.equal(ready('I1'), 0, 'the first paid order left the set switched on');
  assert.equal((await paymentCompleted('O-2')).status, 200);

  const [first, second] = studioOrderMails();
  assert.match(first.text ?? '', /Ruby Set, quantity 1: READY: pull this set/);
  assert.match(second.text ?? '', /Ruby Set, quantity 1: MAKE this set/);
  const [t1, t2] = thankYous();
  assert.ok(t1.text?.includes(shippingTiming(true).standard), `first thank-you: ${t1.text}`);
  assert.ok(t2.text?.includes(shippingTiming(false).standard), `second thank-you: ${t2.text}`);
});

// Catches: a repeated payment webhook (new event id) sending a second studio email, or switching the
// set off again after the studio switched it back on for a new one on hand.
test('a repeated webhook sends one studio email and switches the set off once', async () => {
  await setReady(env.DB as D1Database, 'I1', true);
  bagOrder('O-rep', [{ name: 'Ruby Set', item: 'I1' }]);
  assert.equal((await paymentCompleted('O-rep')).status, 200);
  await setReady(env.DB as D1Database, 'I1', true); // The studio has another one on hand.

  assert.equal((await paymentCompleted('O-rep')).status, 200);
  assert.equal(studioOrderMails().length, 1, 'a repeated webhook sent a second studio email');
  assert.equal(ready('I1'), 1, 'a repeated webhook switched the set off a second time');
  assert.equal(thankYous().length, 1);
  assert.match(studioOrderMails()[0].text ?? '', /READY: pull this set/);
});

// Catches: a failed studio send kept as sent (lost for good), or its retry sending the buyer a second thank-you.
test('a failed studio email fails the webhook; the retry sends it and no second buyer email', async () => {
  bagOrder('O-fail', [{ name: 'Ruby Set', item: 'I1' }]);
  failStudioSends = 1;
  assert.equal((await paymentCompleted('O-fail')).status, 500, 'a failed studio send must fail the webhook so Square retries');
  assert.equal(studioOrderMails().length, 0);
  assert.equal(thankYous().length, 1);

  assert.equal((await paymentCompleted('O-fail')).status, 200);
  assert.equal(studioOrderMails().length, 1, 'the retried webhook did not send the studio email');
  assert.equal(thankYous().length, 1, 'the retry sent a second buyer email');
});

// Catches: a failed switch-off failing the webhook, or stopping the buyer's thank-you or the studio email.
test('a failed switch-off leaves the webhook, the thank-you and the studio email working', async () => {
  await setReady(env.DB as D1Database, 'I1', true);
  bagOrder('O-db', [{ name: 'Ruby Set', item: 'I1' }]);
  env.DB = { ...(env.DB as object), batch: async () => { throw new Error('D1 unavailable'); } };
  assert.equal((await paymentCompleted('O-db')).status, 200);
  assert.equal(thankYous().length, 1);
  assert.ok(thankYous()[0].text?.includes(shippingTiming(false).standard), 'nothing was taken, so the made-to-order timing');
  assert.equal(studioOrderMails().length, 1);
  assert.match(studioOrderMails()[0].text ?? '', /MAKE this set/);
});

// Catches: a studio email missing a part the studio ships from, a quantity over 1 of a ready set taken
// as READY (the switch means one on hand), or an unescaped set name reaching the HTML.
test('studio email: subject, each set with quantity and READY or MAKE, shipping, ship-to, buyer, total, reference, escaped', async () => {
  await setReady(env.DB as D1Database, 'I1', true);
  await setReady(env.DB as D1Database, 'I2', true);
  bagOrder('O-full', [
    { name: 'Ruby <b>Set</b>', item: 'I1', variation: 'Medium' },
    { name: 'Pearl Set', item: 'I2', qty: 2 },
    { name: 'Sage Set', item: 'I3' },
  ], { shipping: 'Rush Shipping' });
  assert.equal((await paymentCompleted('O-full')).status, 200);

  const [mail] = studioOrderMails();
  assert.equal(mail.subject, 'New paid order: Ruby <b>Set</b> and 2 more');
  for (const line of [
    'Ruby <b>Set</b> (Medium), quantity 1: READY: pull this set',
    'Pearl Set, quantity 2: MAKE this set',
    'Sage Set, quantity 1: MAKE this set',
    'Shipping: Rush Shipping',
    'Ship to: Ana Lopez',
    'Address: 12 Elm St, Apt 2, Hartford, CT 06103',
    `Buyer email: ${BUYER}`,
    'Total: $45.98',
    'Square order reference: O-full',
  ]) assert.ok(mail.text?.includes(line), `text has: ${line}\n${mail.text}`);
  assert.ok(!mail.html.includes('<b>Set</b>'), 'set name not escaped in the html');
  assert.ok(mail.html.includes('Ruby &lt;b&gt;Set&lt;/b&gt; (Medium), quantity 1: READY: pull this set'));
  assert.equal(ready('I2'), 1, 'a ready set bought twice was switched off');
  for (const part of [mail.subject, mail.html, mail.text ?? '']) assert.ok(!part.includes('—'), `em dash in: ${part}`);
});

// Catches (review E1): the switch-off and studio email using their own bag-order rule, so an order whose
// Square metadata marks it a custom order still takes a ready set and emails the studio as a bag order,
// while the thank-you (paidOrderKind, shared) treats it as a custom order.
test('an order marked custom_order with a checkout row takes no set and sends no studio order email', async () => {
  await setReady(env.DB as D1Database, 'I1', true);
  bagOrder('O-custom', [{ name: 'Ruby Set', item: 'I1' }]);
  (orders['O-custom'] as { metadata: Record<string, string> }).metadata = { fothy_kind: 'custom_order' };
  assert.equal((await paymentCompleted('O-custom')).status, 200);
  assert.equal(ready('I1'), 1, 'a custom order switched a ready set off');
  assert.equal(studioOrderMails().length, 0, 'a custom order sent the studio a bag order email');
});

// Catches (#51 review F1): the thank-you and the switch-off each keeping their own list of non-bag kinds,
// so a kind added to one list only got a gift or custom thank-you while its ready sets were still taken.
// paidOrderKind is the one rule both read; each kind it knows, with a shop checkout, is never 'set'.
test('paidOrderKind: gift and custom kinds win over a shop checkout; only a non-quiz checkout is a set', async () => {
  const { paidOrderKind } = await import('../src/lib/paid-set-orders.ts');
  const { QUIZ_CART_PREFIX } = await import('../src/lib/style-quiz-orders.ts');
  const shop = { cart_id: 'cart-1', email: BUYER };
  assert.equal(paidOrderKind({ fothy_kind: 'gift_set' }, shop), 'gift');
  assert.equal(paidOrderKind({ fothy_kind: 'gift_subscription' }, shop), 'gift');
  assert.equal(paidOrderKind({ fothy_kind: 'custom_order' }, shop), 'custom');
  assert.equal(paidOrderKind({}, shop), 'set');
  assert.equal(paidOrderKind({}, { cart_id: `${QUIZ_CART_PREFIX}x`, email: BUYER }), null);
  assert.equal(paidOrderKind({}, null), null);
});

// Catches: a missing ship-to address left out silently, so the studio ships with no address check.
test('studio email: a Square order with no address says the address is missing', async () => {
  bagOrder('O-noaddr', [{ name: 'Ruby Set', item: 'I1' }], { address: null });
  assert.equal((await paymentCompleted('O-noaddr')).status, 200);
  assert.match(studioOrderMails()[0].text ?? '', /The shipping address is missing from the Square order\./);
});
