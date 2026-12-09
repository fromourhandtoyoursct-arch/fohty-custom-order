// Tracking email when Square marks an order shipped (issue #8, D2): signed
// order.fulfillment.updated webhooks sent to the real route over the in-memory D1
// (real migrations), with Square's order lookup and Resend stubbed.
// Imports the loader hooks first, so it also runs alone with `node --test`; the
// source is imported after them, as static imports would resolve its
// extensionless imports before the hooks register.
import '../scripts/ts-hooks.mjs';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { memoryDb } from './helpers/memory-db.ts';

const { default: webhooks } = await import('../src/routes/webhooks-square.ts');

const BUYER = 'buyer@example.test';
const RESEND = 'https://api.resend.com/emails';
const HOOK_URL = 'https://shop.test/api/webhooks/square';
const SIG_KEY = 'sig-key';
/** Fulfillments Square returns, by order id. */
const orders: Record<string, unknown[]> = {};
let mails: { to: string[]; subject: string; html: string; text?: string }[] = [];
let sql: DatabaseSync;
let env: Record<string, unknown>;
let eventSeq = 0;

const realFetch = globalThis.fetch;
before(() => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.href === RESEND) {
      mails.push(JSON.parse(String(init?.body ?? '{}')));
      return Response.json({ id: 'e1' });
    }
    const id = decodeURIComponent(url.pathname.replace('/v2/orders/', ''));
    const fulfillments = orders[id];
    // 404, not 5xx: squareFetch retries 5xx with backoff.
    if (!fulfillments) return new Response('not stubbed', { status: 404 });
    return Response.json({ order: { id, fulfillments } });
  }) as typeof fetch;
});
after(() => { globalThis.fetch = realFetch; });

beforeEach(() => {
  mails = [];
  const m = memoryDb();
  sql = m.sql;
  env = {
    DB: m.db, RESEND_API_KEY: 'k', EMAIL_FROM: 'noreply@example.test', EMAIL_FROM_NAME: 'Test',
    SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't',
    SQUARE_WEBHOOK_SIGNATURE_KEY: SIG_KEY, WEBHOOK_NOTIFICATION_URL: HOOK_URL,
  };
});

/** An order paid through our checkout, so the buyer's email is on its cart. */
function paidOrder(orderId: string, shipment: Record<string, unknown>) {
  sql.prepare(`INSERT INTO carts (id, email) VALUES (?, ?)`).run(`cart-${orderId}`, BUYER);
  sql.prepare(`INSERT INTO checkout_attempts (idempotency_key, cart_id, cart_version, square_order_id, status) VALUES (?, ?, 1, ?, 'completed')`)
    .run(`key-${orderId}`, `cart-${orderId}`, orderId);
  orders[orderId] = [{ uid: 'F1', type: 'SHIPMENT', state: 'COMPLETED', shipment_details: shipment }];
}

/** POST a signed order.fulfillment.updated event, each with a new event id as Square's repeats have. */
async function fulfillmentUpdated(orderId: string) {
  const body = JSON.stringify({
    type: 'order.fulfillment.updated', event_id: `ev-${++eventSeq}`,
    data: { type: 'order_fulfillment_updated', id: orderId, object: { order_fulfillment_updated: { order_id: orderId, fulfillment_update: [{ fulfillment_uid: 'F1', new_state: 'COMPLETED' }] } } },
  });
  const sig = createHmac('sha256', SIG_KEY).update(HOOK_URL + body).digest('base64');
  return webhooks.request('/api/webhooks/square', {
    method: 'POST', body, headers: { 'content-type': 'application/json', 'x-square-hmacsha256-signature': sig },
  }, env);
}

// Bug: a shipped fulfillment only updated the order record; no tracking email was sent,
// though the site promises tracking by email. A repeat for the same fulfillment must not send again.
test('a shipped fulfillment with a tracking number emails the buyer once, with carrier and number', async () => {
  paidOrder('O-ship', { carrier: 'USPS', tracking_number: '9400111899223', tracking_url: 'https://tools.usps.com/t?n=9400111899223' });
  assert.equal((await fulfillmentUpdated('O-ship')).status, 200);
  assert.equal(mails.length, 1, 'one tracking email');
  const [mail] = mails;
  assert.deepEqual(mail.to, [BUYER]);
  for (const part of [mail.subject, mail.html, mail.text ?? '']) assert.ok(!part.includes('—'), `em dash in: ${part}`);
  assert.match(mail.html, /USPS/);
  assert.match(mail.html, /9400111899223/);

  assert.equal((await fulfillmentUpdated('O-ship')).status, 200);
  assert.equal(mails.length, 1, 'a repeated webhook for the same fulfillment sent a second email');
});

// Bug guard: with no tracking number there is nothing to tell the buyer, so nothing is sent.
test('a shipped fulfillment with no tracking number sends no email', async () => {
  paidOrder('O-notrack', { carrier: 'USPS' });
  assert.equal((await fulfillmentUpdated('O-notrack')).status, 200);
  assert.equal(mails.length, 0);
});
