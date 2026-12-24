// A shop bag marked "This is a gift" (#25 slice 2): at payment the order's frozen gift details
// (checkout_attempt_gifts, found through fothy_attempt_id) enter the gift schedule of
// src/lib/gift-delivery.ts as gift_kind gift_order, and the recipient email and the buyer's
// note use the owner's approved words. Signed payment.updated webhooks to the real route over
// the in-memory D1 (real migrations), with Square's order lookup and Resend stubbed.
// Before the fix a paid gift order sent the recipient nothing.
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
const { freezeAttemptGift } = await import('../src/lib/cart-gift.ts');

const BUYER = 'sam@example.test';
const RECIPIENT = 'dana@example.test';
const RESEND = 'https://api.resend.com/emails';
const HOOK_URL = 'https://shop.test/api/webhooks/square';
const SIG_KEY = 'sig-key';
const orders: Record<string, object> = {};
let mails: { to: string[]; subject: string; html: string; text?: string }[] = [];
let logs: string[] = [];
/** Square paths called; a gift order must make no gift card. */
let squarePaths: string[] = [];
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
    squarePaths.push(url.pathname);
    const order = orders[decodeURIComponent(url.pathname.replace('/v2/orders/', ''))];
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
  squarePaths = [];
  failNextBuyerMail = false;
  const m = memoryDb();
  sql = m.sql;
  env = {
    DB: m.db, RESEND_API_KEY: 'k', EMAIL_FROM: 'noreply@example.test', EMAIL_FROM_NAME: 'Test',
    SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't', SQUARE_LOCATION_ID: 'L1',
    SQUARE_WEBHOOK_SIGNATURE_KEY: SIG_KEY, WEBHOOK_NOTIFICATION_URL: HOOK_URL,
  };
});

/**
 * A shop bag order as src/lib/checkout.ts makes it: the attempt row, and with a gift its frozen
 * copy and fothy_gift "1" in the metadata (never the recipient's name or email).
 */
async function shopOrder(orderId: string, gift: { deliver_on?: string | null; gift_message?: string; frozen?: boolean } | null) {
  const key = `key-${orderId}`;
  sql.prepare(`INSERT INTO carts (id, email) VALUES (?, ?)`).run(`cart-${orderId}`, BUYER);
  sql.prepare(`INSERT INTO checkout_attempts (idempotency_key, cart_id, cart_version, square_order_id, status) VALUES (?, ?, 1, ?, 'created')`)
    .run(key, `cart-${orderId}`, orderId);
  if (gift && gift.frozen !== false) {
    await freezeAttemptGift(env.DB as D1Database, key, {
      sender_name: 'Sam Lee', recipient_name: 'Dana Kim', recipient_email: RECIPIENT,
      deliver_on: gift.deliver_on ?? null, gift_message: gift.gift_message ?? 'Happy birthday, Dana!',
    });
  }
  orders[orderId] = {
    id: orderId, total_money: { amount: 4598, currency: 'USD' },
    line_items: [
      { name: 'Ruby Set', catalog_object_id: 'VAR1', quantity: '1', base_price_money: { amount: 3999, currency: 'USD' } },
      { name: 'Standard Shipping', quantity: '1' },
    ],
    metadata: { fothy_cart_id: `cart-${orderId}`, fothy_attempt_id: key, fothy_shipping_method: 'standard', ...(gift ? { fothy_gift: '1' } : {}) },
    fulfillments: [{ type: 'SHIPMENT', shipment_details: { recipient: { display_name: 'Sam Lee' } } }],
  };
}

/** POST a signed payment.updated as Square sends it, each with a new event id as Square's repeats have. */
async function paymentCompleted(orderId: string) {
  const body = JSON.stringify({
    merchant_id: 'M1', type: 'payment.updated', event_id: `ev-${++eventSeq}`, created_at: '2026-12-24T17:02:11.000Z',
    data: { type: 'payment', id: `PAY-${orderId}`, object: { payment: {
      id: `PAY-${orderId}`, order_id: orderId, status: 'COMPLETED', source_type: 'CARD', location_id: 'L1',
      amount_money: { amount: 4598, currency: 'USD' }, total_money: { amount: 4598, currency: 'USD' },
      receipt_url: `https://squareup.com/receipt/preview/PAY-${orderId}`, buyer_email_address: BUYER,
    } } },
  });
  const sig = createHmac('sha256', SIG_KEY).update(HOOK_URL + body).digest('base64');
  return webhooks.request('/api/webhooks/square', {
    method: 'POST', body, headers: { 'content-type': 'application/json', 'x-square-hmacsha256-signature': sig },
  }, env);
}

const toRecipient = () => mails.filter((m) => m.to[0] === RECIPIENT);
const notes = () => mails.filter((m) => m.to[0] === BUYER && m.subject !== 'Thank you for your purchase');
const giftRow = (orderId: string) => sql.prepare(`SELECT status, gift_kind, deliver_on, gift_card_id FROM gift_card_activations WHERE square_order_id = ?`).get(orderId);
/** The email's paragraphs as the site's shell writes them (src/lib/buyer-emails.ts P_STYLE), unescaped. */
const htmlLines = (html: string) => [...html.matchAll(/<p style="font-family:Jost[^"]*">([^<]*)<\/p>/g)]
  .map((m) => m[1].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&'));

const SIGN_OFF = ['With love,', 'From Our Hand To Yours'];
const RECIPIENT_LINES = ['Hi Dana,', 'Sam Lee sent you a gift from From Our Hand To Yours.', 'Sam\'s message to you: "Happy birthday, Dana!"'];

// Catches: a paid gift order sending the recipient nothing, any word off the owner's approved Design, the
// buyer's note sent before the recipient email or with the gift card line, and a Square gift card made for it.
test('undated gift order: the recipient email, then the buyer note, word for word; no gift card', async () => {
  await shopOrder('GO-1', {});
  assert.equal((await paymentCompleted('GO-1')).status, 200);

  assert.equal(toRecipient().length, 1);
  const r = toRecipient()[0];
  assert.equal(r.subject, 'Sam Lee sent you a gift from From Our Hand To Yours');
  assert.deepEqual(r.text?.split('\n\n'), [...RECIPIENT_LINES, SIGN_OFF.join('\n')]);
  assert.deepEqual(htmlLines(r.html), RECIPIENT_LINES);
  assert.match(r.html, /font-style:italic;[^>]*>With love,<br>From Our Hand To Yours/);

  assert.equal(notes().length, 1);
  const n = notes()[0];
  assert.equal(n.subject, 'Dana has received your gift');
  assert.deepEqual(n.text?.split('\n\n'), ['Dana has received your gift email.', SIGN_OFF.join('\n')]);
  assert.deepEqual(htmlLines(n.html), ['Dana has received your gift email.']);
  assert.ok(mails.indexOf(r) < mails.indexOf(n), 'the note comes after the recipient email');

  assert.deepEqual({ ...giftRow('GO-1') }, { status: 'active', gift_kind: 'gift_order', deliver_on: null, gift_card_id: null });
  assert.ok(!squarePaths.some((p) => p.startsWith('/v2/gift-cards')), squarePaths.join(', '));
});

// Catches: the recipient email naming the set or the price, which the owner left out so the package stays a surprise.
test('the recipient email names no set and no price', async () => {
  await shopOrder('GO-P', {});
  await paymentCompleted('GO-P');
  const r = toRecipient()[0];
  assert.ok(!/Ruby|Set\b|\$|45\.98|39\.99|Shipping/.test(r.subject + r.html + r.text), r.text);
});

// Catches: an empty "<Buyer>'s message to you" line when the buyer left no message.
test('gift order with no message: the recipient email has no message line', async () => {
  await shopOrder('GO-M', { gift_message: '' });
  await paymentCompleted('GO-M');
  assert.deepEqual(toRecipient()[0].text?.split('\n\n'), [...RECIPIENT_LINES.slice(0, 2), SIGN_OFF.join('\n')]);
});

// Catches: a dated gift order sent at payment, or never sent by the daily run on its date.
test('dated gift order: no recipient email until sendDueGifts runs on that date', async () => {
  await shopOrder('GO-D', { deliver_on: '2099-01-15' });
  await paymentCompleted('GO-D');
  assert.equal(toRecipient().length, 0);
  assert.equal(notes().length, 0);
  assert.equal(giftRow('GO-D')?.status, 'scheduled');
  assert.deepEqual(await sendDueGifts(env as never, new Date('2099-01-14T13:00:00Z')), { due: 0, sent: 0 }, 'the day before: nothing');
  assert.deepEqual(await sendDueGifts(env as never, new Date('2099-01-15T13:00:00Z')), { due: 1, sent: 1 });
  assert.equal(toRecipient().length, 1);
  assert.deepEqual(notes().map((m) => m.subject), ['Dana has received your gift']);
});

// Catches: a repeated payment event or a later daily run sending the recipient email or the buyer note again.
test('replayed payment event and a later daily run: no second recipient email or buyer note', async () => {
  await shopOrder('GO-R', {});
  await paymentCompleted('GO-R');
  await paymentCompleted('GO-R');
  assert.deepEqual(await sendDueGifts(env as never, new Date('2099-01-15T13:00:00Z')), { due: 0, sent: 0 });
  assert.equal(toRecipient().length, 1);
  assert.equal(notes().length, 1);
});

// Catches: every paid shop order treated as a gift.
test('paid order without fothy_gift: no gift row, no recipient email, no buyer note', async () => {
  await shopOrder('GO-N', null);
  assert.equal((await paymentCompleted('GO-N')).status, 200);
  assert.equal(giftRow('GO-N'), undefined);
  assert.equal(toRecipient().length, 0);
  assert.equal(notes().length, 0);
});

// Catches: the gift email going to a recipient who asked for no emails, or the buyer told it arrived.
test('recipient on the suppression list: no recipient email, no buyer note, not tried again', async () => {
  sql.prepare(`INSERT INTO suppression_list (email, reason) VALUES (?, 'unsubscribe')`).run(RECIPIENT);
  await shopOrder('GO-S', {});
  await paymentCompleted('GO-S');
  assert.equal(toRecipient().length, 0);
  assert.equal(notes().length, 0);
  assert.equal(giftRow('GO-S')?.status, 'suppressed');
  assert.deepEqual(await sendDueGifts(env as never, new Date('2099-01-15T13:00:00Z')), { due: 0, sent: 0 });
});

// Catches: a gift order whose thank-you failed at payment never getting the note, as its thank-you is a set order's.
test('a failed thank-you at payment: Square\'s retry sends the thank-you, then the buyer note', async () => {
  await shopOrder('GO-T', {});
  failNextBuyerMail = true;
  assert.equal((await paymentCompleted('GO-T')).status, 500, 'the webhook fails so Square retries');
  assert.equal(toRecipient().length, 1, 'the recipient gift is not held back');
  assert.equal((await paymentCompleted('GO-T')).status, 200);
  assert.deepEqual(mails.filter((m) => m.to[0] === BUYER).map((m) => m.subject), ['Thank you for your purchase', 'Dana has received your gift']);
  assert.equal(toRecipient().length, 1);
});

// Catches: fothy_gift with no frozen details passing silently, or stored with empty names.
test('fothy_gift with no frozen gift details: no gift row, the skip is logged', async () => {
  await shopOrder('GO-X', { frozen: false });
  assert.equal((await paymentCompleted('GO-X')).status, 200);
  assert.equal(giftRow('GO-X'), undefined);
  assert.ok(logs.some((l) => l.includes('webhook.gift_email.skipped') && l.includes('no_gift_details') && l.includes('GO-X')), logs.join('\n'));
});
