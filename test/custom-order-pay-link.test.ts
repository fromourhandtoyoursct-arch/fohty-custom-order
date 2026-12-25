// The older "Make pay link" button on /admin/orders is gone (#34): Confirm (src/routes/admin.tsx,
// src/lib/custom-orders.ts) is the one way to make a custom order's link. A link the old button made
// (a Square order with fothy_kind custom_order and no Confirm) must still bring its thank-you
// (src/lib/buyer-emails.ts). Runs through the whole Worker (session, CSRF, webhook signature) over
// the in-memory D1, with Square and Resend stubbed.
// Imports the loader hooks first, so it also runs alone with `node --test`.
import '../scripts/ts-hooks.mjs';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { addUser, memoryDb } from './helpers/memory-db.ts';

const { default: worker } = await import('../src/index.ts');
const { STUDIO_EMAIL } = await import('../src/lib/admin.ts');
const { sha256Base64Url } = await import('../src/lib/crypto.ts');

const BUYER = 'casey@example.test';
const ORIGIN = 'https://shop.example.test';
const HOOK_URL = `${ORIGIN}/api/webhooks/square`;
const SIG_KEY = 'sig-key';
const LINK_URL = 'https://square.link/u/CUSTOM1';
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

/** Bodies POSTed to Square's payment-links endpoint. */
let linkBodies: { order: { metadata: Record<string, string>; line_items: unknown[] } }[] = [];
/** Square orders by id, as GET /v2/orders/:id returns them. */
let orders: Record<string, object> = {};
let mails: { to: string[]; subject: string; text?: string }[] = [];
let sql: DatabaseSync;
let env: Record<string, unknown>;

const realFetch = globalThis.fetch;
const realLog = console.log;
const realWarn = console.warn;
before(() => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.hostname === 'api.resend.com') {
      mails.push(JSON.parse(String(init?.body ?? '{}')));
      return Response.json({ id: 'e1' });
    }
    if (url.pathname === '/v2/online-checkout/payment-links') {
      linkBodies.push(JSON.parse(String(init?.body ?? '{}')));
      return Response.json({ payment_link: { id: 'PL1', url: LINK_URL, order_id: 'SQ-CUSTOM-1' } });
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
  linkBodies = [];
  orders = {};
  mails = [];
  const m = memoryDb();
  sql = m.sql;
  env = {
    DB: m.db, CACHE: { get: async () => null }, SITE_ORIGIN: ORIGIN, EMAIL_FROM_NAME: 'Test',
    RESEND_API_KEY: 'k', EMAIL_FROM: 'noreply@example.test', SQUARE_LOCATION_ID: 'L1',
    SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't',
    SQUARE_WEBHOOK_SIGNATURE_KEY: SIG_KEY, WEBHOOK_NOTIFICATION_URL: HOOK_URL,
  };
  sql.prepare(`INSERT INTO custom_orders (id, email, brief_json, created_at) VALUES ('FOTHY-CO-ABC', ?, '{}', 1000)`).run(BUYER);
});

/** Signs a user in the way createSession does: a sessions row keyed by the cookie token's hash. */
async function signIn(email: string): Promise<string> {
  const userId = addUser(sql, email);
  const token = `session-${userId}`;
  sql.prepare(`INSERT INTO sessions (id_hash, user_id, expires_at) VALUES (?, ?, ?)`)
    .run(await sha256Base64Url(token), userId, Math.floor(Date.now() / 1000) + 3600);
  return token;
}

/** The removed pay-link form's POST, with the CSRF cookie and field it sent. */
async function makePayLink(session: string, amount: string) {
  const res = await worker.fetch(new Request(`${ORIGIN}/admin/orders/FOTHY-CO-ABC/pay-link`, {
    method: 'POST',
    headers: { cookie: `__Host-csrf=fixedcsrftoken; __Host-session=${session}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _csrf: 'fixedcsrftoken', amount }).toString(),
  }), env as never, ctx);
  return { status: res.status, body: await res.text() };
}

/** A signed payment.updated COMPLETED for the order, shaped as Square sends it. */
async function paymentCompleted(orderId: string, eventId = `ev-${orderId}`) {
  const body = JSON.stringify({
    merchant_id: 'M1', type: 'payment.updated', event_id: eventId, created_at: '2026-12-25T17:02:11.000Z',
    data: { type: 'payment', id: `PAY-${orderId}`, object: { payment: {
      id: `PAY-${orderId}`, order_id: orderId, status: 'COMPLETED', source_type: 'CARD', location_id: 'L1',
      amount_money: { amount: 6500, currency: 'USD' }, total_money: { amount: 6500, currency: 'USD' },
      buyer_email_address: BUYER, receipt_url: `https://squareup.com/receipt/preview/PAY-${orderId}`,
    } } },
  });
  const sig = createHmac('sha256', SIG_KEY).update(HOOK_URL + body).digest('base64');
  return worker.fetch(new Request(HOOK_URL, {
    method: 'POST', body, headers: { 'content-type': 'application/json', 'x-square-hmacsha256-signature': sig },
  }), env as never, ctx);
}

// The Square order is the one the removed button built (createCustomOrderPayLink's metadata, no
// Confirm). Catches the webhook dropping that unconfirmed custom order (no thank-you, the finding
// of #0), or a second payment event sending a second thank-you.
test('a paid link made the old way gets the custom thank-you once', async () => {
  orders['SQ-CUSTOM-1'] = {
    id: 'SQ-CUSTOM-1', state: 'COMPLETED', total_money: { amount: 6500, currency: 'USD' },
    metadata: { fothy_kind: 'custom_order', fothy_custom_order_id: 'FOTHY-CO-ABC' },
    line_items: [{ name: 'Custom set', quantity: '1', base_price_money: { amount: 6500, currency: 'USD' } }],
  };

  assert.equal((await paymentCompleted('SQ-CUSTOM-1')).status, 200);
  assert.equal((await paymentCompleted('SQ-CUSTOM-1', 'ev-repeat')).status, 200);
  const thanks = mails.filter((m) => m.to[0] === BUYER && m.subject === 'Thank you for your purchase');
  assert.equal(thanks.length, 1, JSON.stringify(mails.map((m) => [m.to, m.subject])));
  assert.ok(thanks[0].text?.includes('Your custom set ships within 3 to 5 business days'), thanks[0].text);
});

// Catches (#34) the old button left on the order card beside Confirm: two price fields, one of
// which makes a link and emails nobody.
test('/admin/orders shows no Make pay link button and one price field for a confirmable order', async () => {
  const studio = await signIn(STUDIO_EMAIL);
  const res = await worker.fetch(new Request(`${ORIGIN}/admin/orders`, {
    headers: { cookie: `__Host-session=${studio}` },
  }), env as never, ctx);
  const page = await res.text();
  assert.equal(res.status, 200, page);
  assert.ok(page.includes('/admin/orders/FOTHY-CO-ABC/confirm'), 'the order still has its Confirm form');
  assert.ok(!page.includes('Make pay link'), 'no Make pay link button');
  assert.ok(!page.includes('/pay-link'), 'no form posts to the old route');
  assert.equal(page.match(/Price in dollars/g)?.length, 1);
});

// Catches (#34) the old route left in place: the studio could still make an unannounced Square link.
test('POST /admin/orders/<id>/pay-link is the plain 404 for the studio and makes no Square link', async () => {
  const studio = await signIn(STUDIO_EMAIL);
  const made = await makePayLink(studio, '65.00');
  assert.equal(made.status, 404);
  assert.equal(linkBodies.length, 0);
});
