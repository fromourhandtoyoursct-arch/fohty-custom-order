// Buyer "Thank you for your purchase" email at payment (#23 slice 1) and the gift-delivered
// note when the recipient's gift email is sent (slice 2), both src/lib/buyer-emails.ts:
// signed payment.updated webhooks with captured-shape Square payment payloads sent to the real
// route over the in-memory D1 (real migrations), with Square's order lookup and Resend stubbed.
// Before the fix a paying buyer heard nothing from the brand (only Square's receipt).
// Imports the loader hooks first, so it also runs alone with `node --test`; the source is
// imported after them, as static imports would resolve its extensionless imports before the hooks register.
import '../scripts/ts-hooks.mjs';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { memoryDb } from './helpers/memory-db.ts';

const { default: webhooks } = await import('../src/routes/webhooks-square.ts');
const { sendDueGifts } = await import('../src/lib/gift-delivery.ts');

const BUYER = 'jordan@example.test';
const RESEND = 'https://api.resend.com/emails';
const HOOK_URL = 'https://shop.test/api/webhooks/square';
const SIG_KEY = 'sig-key';
/** Square orders by id, as GET /v2/orders/:id returns them. */
const orders: Record<string, object> = {};
/** An HTTP status Square answers the order lookup with instead, by order id. */
const orderFailure: Record<string, number> = {};
let mails: { to: string[]; subject: string; html: string; text?: string }[] = [];
let logs: string[] = [];
/** When set, Resend refuses the next email to the buyer with a 422 (a failed thank-you), then clears. */
let failNextBuyerMail = false;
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
      if (failNextBuyerMail && mail.to[0] === BUYER) {
        failNextBuyerMail = false;
        return new Response('refused', { status: 422 });
      }
      mails.push(mail);
      return Response.json({ id: 'e1' });
    }
    // The Square gift card a paid Gift a Set makes (#24), so its recipient email goes out.
    if (url.pathname === '/v2/gift-cards') return Response.json({ gift_card: { id: 'GC-1', gan: '7783000000000000', state: 'PENDING' } });
    if (url.pathname === '/v2/gift-cards/activities') return Response.json({ gift_card_activity: { id: 'GCA-1' } });
    const id = decodeURIComponent(url.pathname.replace('/v2/orders/', ''));
    if (orderFailure[id]) return Response.json({ errors: [{ category: 'AUTHENTICATION_ERROR', code: 'UNAUTHORIZED' }] }, { status: orderFailure[id] });
    const order = orders[id];
    // 404, not 5xx: squareFetch retries 5xx with backoff.
    return order ? Response.json({ order }) : new Response('not stubbed', { status: 404 });
  }) as typeof fetch;
  console.log = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };
  console.warn = () => {};
});
after(() => {
  globalThis.fetch = realFetch;
  console.log = realLog;
  console.warn = realWarn;
});

beforeEach(() => {
  mails = [];
  logs = [];
  failNextBuyerMail = false;
  const m = memoryDb();
  sql = m.sql;
  env = {
    DB: m.db, RESEND_API_KEY: 'k', EMAIL_FROM: 'noreply@example.test', EMAIL_FROM_NAME: 'Test',
    SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't',
    SQUARE_WEBHOOK_SIGNATURE_KEY: SIG_KEY, WEBHOOK_NOTIFICATION_URL: HOOK_URL,
  };
});

/** A Gift a Set order as /subscriptions creates it (src/routes/subscriptions.tsx), for Bea. */
function giftOrder(orderId: string, extra: Record<string, string> = {}) {
  orders[orderId] = {
    id: orderId, state: 'COMPLETED', total_money: { amount: 4500, currency: 'USD' },
    line_items: [{ name: 'Gift a Set', quantity: '1', base_price_money: { amount: 4500, currency: 'USD' } }],
    tenders: [{ type: 'CARD', payment_id: `PAY-${orderId}`, card_details: { card: { fingerprint: 'sq-1-FP' } } }],
    metadata: {
      fothy_kind: 'gift_set', gift_sender_name: 'Jordan Rivera', gift_recipient_name: 'Bea Lopez',
      gift_recipient_email: 'bea@example.test', gift_deliver_on: '', gift_message: 'Enjoy', ...extra,
    },
  };
}

/**
 * A shop cart order paid through our checkout (src/lib/checkout.ts), shipped by the chosen method,
 * its set line carrying the item id I1 as createCheckoutLink sends it.
 */
function setOrder(orderId: string, shipping: 'standard' | 'rush') {
  sql.prepare(`INSERT INTO carts (id, email) VALUES (?, ?)`).run(`cart-${orderId}`, BUYER);
  sql.prepare(`INSERT INTO checkout_attempts (idempotency_key, cart_id, cart_version, square_order_id, status) VALUES (?, ?, 1, ?, 'created')`)
    .run(`key-${orderId}`, `cart-${orderId}`, orderId);
  orders[orderId] = {
    id: orderId, total_money: { amount: 4598, currency: 'USD' },
    line_items: [
      { name: 'Ruby Set', catalog_object_id: 'VAR1', quantity: '1', metadata: { fothy_item_id: 'I1' } },
      { name: shipping === 'rush' ? 'Rush Shipping' : 'Standard Shipping', quantity: '1' },
    ],
    metadata: { fothy_cart_id: `cart-${orderId}`, fothy_attempt_id: `key-${orderId}`, fothy_shipping_method: shipping },
    fulfillments: [{ type: 'SHIPMENT', shipment_details: { recipient: { display_name: 'Jordan Rivera' } } }],
  };
}

/**
 * POST a signed payment.updated, shaped as Square sends it, each with a new event id as Square's
 * repeats have. An empty buyerEmail leaves buyer_email_address off the payment.
 */
async function paymentCompleted(orderId: string, buyerEmail = BUYER) {
  const body = JSON.stringify({
    merchant_id: 'M1', type: 'payment.updated', event_id: `ev-${++eventSeq}`, created_at: '2026-12-24T17:02:11.000Z',
    data: { type: 'payment', id: `PAY-${orderId}`, object: { payment: {
      id: `PAY-${orderId}`, order_id: orderId, status: 'COMPLETED', source_type: 'CARD', location_id: 'L1',
      amount_money: { amount: 4500, currency: 'USD' }, total_money: { amount: 4500, currency: 'USD' },
      card_details: { status: 'CAPTURED', card: { card_brand: 'VISA', last_4: '1111' } },
      receipt_number: 'PAXk', receipt_url: `https://squareup.com/receipt/preview/PAY-${orderId}`,
      ...(buyerEmail ? { buyer_email_address: buyerEmail } : {}),
    } } },
  });
  const sig = createHmac('sha256', SIG_KEY).update(HOOK_URL + body).digest('base64');
  return webhooks.request('/api/webhooks/square', {
    method: 'POST', body, headers: { 'content-type': 'application/json', 'x-square-hmacsha256-signature': sig },
  }, env);
}

const toBuyer = () => mails.filter((m) => m.to[0] === BUYER);
/** The buyer's thank-yous only: a gift sent at payment also brings its "has received your gift" note. */
const thankYous = () => toBuyer().filter((m) => m.subject === 'Thank you for your purchase');

// Catches: no buyer email for a paid gift (#23, the owner's Jordan example), the wrong greeting or
// recipient sentence, a missing text part or design rule, and a repeat payment event sending again.
test('gift order: one thank-you with the Jordan greeting and recipient sentence; a second payment event sends nothing more', async () => {
  giftOrder('GIFT-J');
  assert.equal((await paymentCompleted('GIFT-J')).status, 200);
  assert.equal(thankYous().length, 1, 'one buyer email');
  const m = thankYous()[0];
  assert.equal(m.subject, 'Thank you for your purchase');
  for (const line of ['Hello Jordan, thank you for your purchase.', 'We are working on fulfilling your order and will let you know once Bea receives their gift card email.', 'Gift a Set, $45.00']) {
    assert.ok(m.html.includes(line), `html has: ${line}`);
    assert.ok(m.text?.includes(line), `text has: ${line}`);
  }
  assert.match(m.html, /font-family:'Playfair Display'/);
  assert.match(m.html, /font-family:Jost/);
  assert.match(m.html, /background:#F5F0E8/);
  assert.match(m.html, /font-style:italic;[^>]*>With love,<br>From Our Hand To Yours/);
  assert.ok(!/—|unsubscribe|tracking/i.test(m.html + m.text), 'no em dash, marketing footer or tracking promise');

  assert.equal((await paymentCompleted('GIFT-J')).status, 200);
  assert.equal(thankYous().length, 1, 'the repeat event sends nothing more');
  assert.deepEqual({ ...sql.prepare(`SELECT kind, buyer_email, buyer_first_name, recipient_first_name FROM buyer_emails WHERE order_id = 'GIFT-J'`).get() },
    { kind: 'gift', buyer_email: BUYER, buyer_first_name: 'Jordan', recipient_first_name: 'Bea' });
});

// Catches: the buyer email read only from the payment, so a gift whose payment has none is never thanked.
test('gift order with no payment email: sent to the gift form sender email in metadata', async () => {
  giftOrder('GIFT-M', { gift_sender_email: BUYER });
  await paymentCompleted('GIFT-M', '');
  assert.equal(thankYous().length, 1);
});

// Catches E1: a failed Square order lookup read as "no order", so the webhook answered 200,
// Square never retried and the buyer was never thanked. 401, not 5xx: squareFetch retries 5xx with backoff.
test('a failed order lookup fails the webhook, and Square\'s retry sends the one thank-you', async () => {
  giftOrder('GIFT-F');
  orderFailure['GIFT-F'] = 401;
  assert.equal((await paymentCompleted('GIFT-F')).status, 500, 'the webhook fails so Square retries');
  assert.equal(thankYous().length, 0);
  assert.equal(sql.prepare(`SELECT COUNT(*) AS n FROM buyer_emails`).get()?.n, 0);
  delete orderFailure['GIFT-F'];
  assert.equal((await paymentCompleted('GIFT-F')).status, 200);
  assert.equal(thankYous().length, 1);
});

// Catches: a scheduled gift promising delivery now or tracking, instead of its scheduled date.
test('scheduled gift: shows the scheduled date and no delivery or tracking promise', async () => {
  giftOrder('GIFT-S', { gift_deliver_on: '2099-01-15' });
  await paymentCompleted('GIFT-S');
  const m = thankYous()[0];
  const line = 'We are working on fulfilling your order. The gift card email for Bea is scheduled to go out on January 15, 2099, and we will let you know once Bea receives it.';
  assert.ok(m.text?.includes(line), m.text);
  assert.ok(!/tracking|deliver|business day/i.test(m.html + m.text), 'no delivery or tracking promise');
});

// Catches: a set order without its set name or with the wrong shipping expectations, and (#51) a
// made-to-order set (no ready_sets row) promised the old 1 to 2 days.
test('set order, standard shipping: the set name and the made-to-order shipping line word for word', async () => {
  setOrder('SET-1', 'standard');
  await paymentCompleted('SET-1');
  assert.equal(thankYous().length, 1);
  const m = thankYous()[0];
  assert.equal(m.subject, 'Thank you for your purchase');
  for (const line of ['Hello Jordan, thank you for your purchase.', 'Ships in 3 to 5 business days, then delivered in 3 to 7 business days. We will email you the tracking number once it ships.', 'Ruby Set, $45.98 paid']) {
    assert.ok(m.html.includes(line), `html has: ${line}`);
    assert.ok(m.text?.includes(line), `text has: ${line}`);
  }
});

// Catches: a rush order told the standard timing instead of its chosen method, or "next business day".
test('set order, rush shipping: the made-to-order rush line word for word', async () => {
  setOrder('SET-R', 'rush');
  await paymentCompleted('SET-R');
  assert.ok(thankYous()[0].text?.includes('We make yours first. Ships in 1 to 2 business days, priority delivery. We will email you the tracking number once it ships.'), thankYous()[0].text);
});

// Catches (#51): the thank-you ignoring the ready_sets switch, so a set on hand is told 3 to 5 days.
test('set order of a Ready to ship set: the ready standard line word for word', async () => {
  sql.prepare(`INSERT INTO ready_sets (item_id, ready, updated_at) VALUES ('I1', 1, 0)`).run();
  setOrder('SET-READY', 'standard');
  await paymentCompleted('SET-READY');
  assert.ok(thankYous()[0].text?.includes('Ships in 2 to 3 business days, then delivered in 3 to 7 business days. We will email you the tracking number once it ships.'), thankYous()[0].text);
});

// Catches: a paid custom order told the ready-made 1 to 2 days instead of 3 to 5.
test('custom order: the 3 to 5 business days shipping line word for word', async () => {
  orders['CUST-1'] = { id: 'CUST-1', total_money: { amount: 6500, currency: 'USD' }, line_items: [{ name: 'Custom set', quantity: '1' }], metadata: { fothy_kind: 'custom_order' } };
  await paymentCompleted('CUST-1');
  const m = thankYous()[0];
  assert.equal(m.subject, 'Thank you for your purchase');
  assert.ok(m.text?.includes('Hello, thank you for your purchase.'), 'no name known: "Hello"');
  assert.ok(m.text?.includes('Your custom set ships within 3 to 5 business days after your order is confirmed. We will email you the tracking number once it ships.'), m.text);
});

// Catches: a missing buyer email throwing (failing the webhook) or passing silently with no log.
test('no email on the payment or in metadata: nothing sent to a buyer, the skip is logged, the webhook answers 200', async () => {
  giftOrder('GIFT-N');
  assert.equal((await paymentCompleted('GIFT-N', '')).status, 200);
  assert.deepEqual(mails.map((m) => m.subject).filter((s) => s === 'Thank you for your purchase'), []);
  assert.ok(logs.some((l) => l.startsWith('buyer_email.skipped') && l.includes('no_buyer_email') && l.includes('GIFT-N')), logs.join('\n'));
  assert.equal(sql.prepare(`SELECT COUNT(*) AS n FROM buyer_emails`).get()?.n, 0);
});

// Catches: the thank-you ignoring the suppression list the other buyer emails respect.
test('suppressed buyer: no thank-you is sent', async () => {
  sql.prepare(`INSERT INTO suppression_list (email, reason) VALUES (?, 'unsubscribe')`).run(BUYER);
  setOrder('SET-X', 'standard');
  await paymentCompleted('SET-X');
  assert.equal(thankYous().length, 0);
});

// ---- #23 slice 2: the buyer's "<Recipient> has received your gift" note (src/lib/gift-delivery.ts deliverGift).

/** A gift stored for the cron, due on its date, as sendGiftForOrder leaves a scheduled one (its gift card made at payment, #24). */
function dueGift(orderId: string) {
  sql.prepare(
    `INSERT INTO gift_card_activations (square_order_id, square_payment_id, recipient_email, recipient_name, sender_name, gift_message, amount_cents, status, deliver_on, gift_kind, gift_card_id, gan)
       VALUES (?, '', 'bea@example.test', 'Bea Lopez', 'Jordan Rivera', 'Enjoy', 4500, 'scheduled', '2026-12-24', 'gift_set', 'GC-1', '7783000000000000')`
  ).run(orderId);
}
const CRON_NOW = new Date('2026-12-24T13:00:00Z');
const toRecipient = () => mails.filter((m) => m.to[0] === 'bea@example.test');

// Catches: no buyer note when the gift goes out at payment (the webhook used to store the buyer
// only after the gift send), the wrong subject or body line, a missing text part or design rule,
// and a repeated delivery run of the same order sending the note again.
test('gift sent at payment: the buyer gets "Bea has received your gift" once; a repeated delivery run sends nothing more', async () => {
  giftOrder('GIFT-D');
  assert.equal((await paymentCompleted('GIFT-D')).status, 200);
  assert.equal(toRecipient().length, 1, 'the recipient gift email went out');
  assert.deepEqual(toBuyer().map((m) => m.subject), ['Thank you for your purchase', 'Bea has received your gift']);
  const m = toBuyer()[1];
  assert.ok(m.html.includes('Bea has received the gift card email.'), m.html);
  assert.ok(m.text?.includes('Bea has received the gift card email.'), m.text);
  assert.match(m.html, /font-family:'Playfair Display'/);
  assert.match(m.html, /font-family:Jost/);
  assert.match(m.html, /background:#F5F0E8/);
  assert.match(m.html, /font-style:italic;[^>]*>With love,<br>From Our Hand To Yours/);
  assert.ok(!/—|unsubscribe/i.test(m.html + m.text), 'no em dash or marketing footer');

  // The same order delivered again (its row put back to scheduled): the recipient email goes, the buyer note does not.
  sql.prepare(`UPDATE gift_card_activations SET status = 'scheduled', deliver_on = '2026-12-24' WHERE square_order_id = 'GIFT-D'`).run();
  assert.deepEqual(await sendDueGifts(env as never, CRON_NOW), { due: 1, sent: 1 });
  assert.equal(toRecipient().length, 2);
  assert.equal(toBuyer().length, 2, 'no second gift-delivered note');
});

// Catches E1: a thank-you that fails at payment, while the gift goes out at once with no buyer stored
// to tell, so Square's retry sent the thank-you and the buyer never got the gift-delivered note.
test('a failed thank-you at payment: the gift still goes out, and Square\'s retry sends the thank-you then the note', async () => {
  giftOrder('GIFT-R');
  failNextBuyerMail = true;
  assert.equal((await paymentCompleted('GIFT-R')).status, 500, 'the webhook fails so Square retries');
  assert.equal(toRecipient().length, 1, 'the recipient gift is not held back');
  assert.equal(toBuyer().length, 0);
  assert.equal((await paymentCompleted('GIFT-R')).status, 200);
  assert.deepEqual(toBuyer().map((m) => m.subject), ['Thank you for your purchase', 'Bea has received your gift']);
  assert.equal(toRecipient().length, 1, 'the retry sends the recipient nothing more');
});

// Catches: the cron's delivery throwing, or marking the gift failed, when the order has no stored buyer,
// or the skip passing with no log or a reason that is not true for every no-row case (E2).
test('cron delivery with no buyer stored: the recipient gift goes out, nothing to a buyer, the skip is logged', async () => {
  dueGift('GIFT-NB');
  assert.deepEqual(await sendDueGifts(env as never, CRON_NOW), { due: 1, sent: 1 });
  assert.equal(toRecipient().length, 1);
  assert.equal(mails.length, 1, 'only the recipient email');
  assert.equal(sql.prepare(`SELECT status FROM gift_card_activations WHERE square_order_id = 'GIFT-NB'`).get()?.status, 'active');
  assert.ok(logs.some((l) => l.startsWith('buyer_email.skipped') && l.includes('no_thank_you_sent') && l.includes('gift_delivered') && l.includes('GIFT-NB')), logs.join('\n'));
});

// Catches: the gift-delivered note ignoring the suppression list for a buyer who unsubscribed after paying.
test('cron delivery for a suppressed buyer: no gift-delivered note', async () => {
  dueGift('GIFT-SX');
  sql.prepare(`INSERT INTO buyer_emails (order_id, kind, buyer_email, recipient_first_name) VALUES ('GIFT-SX', 'gift', ?, 'Bea')`).run(BUYER);
  sql.prepare(`INSERT INTO suppression_list (email, reason) VALUES (?, 'unsubscribe')`).run(BUYER);
  assert.deepEqual(await sendDueGifts(env as never, CRON_NOW), { due: 1, sent: 1 });
  assert.equal(toBuyer().length, 0);
});
