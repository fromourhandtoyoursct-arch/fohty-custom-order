// The studio's "tax may need a correction" email (#50 D6, src/lib/tax-state-email.ts): signed
// payment.updated webhooks sent to the real route over the in-memory D1 (real migrations), with
// Square's order lookup and Resend stubbed. Before the fix a buyer who changed the address on
// Square's page to the other side of CT paid the wrong tax and the studio was never told.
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

const BUYER = 'buyer@example.test';
const RESEND = 'https://api.resend.com/emails';
const HOOK_URL = 'https://shop.test/api/webhooks/square';
const SIG_KEY = 'sig-key';
/** Square orders by id, as GET /v2/orders/:id returns them. */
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

/** The Square order, shipped to `shipState` (as the buyer left it on Square's page). */
function squareOrder(orderId: string, shipState: string) {
  orders[orderId] = {
    id: orderId, total_money: { amount: 4598, currency: 'USD' },
    fulfillments: [{ type: 'SHIPMENT', shipment_details: { recipient: { display_name: 'Ana B', address: { administrative_district_level_1: shipState } } } }],
  };
}

/** A bag order whose link was taxed by `taxState` (createPaymentLink saves it), shipped to `shipState`. */
function bagOrder(orderId: string, taxState: string, shipState: string) {
  sql.prepare(`INSERT INTO carts (id, email) VALUES (?, ?)`).run(`cart-${orderId}`, BUYER);
  sql.prepare(`INSERT INTO checkout_attempts (idempotency_key, cart_id, cart_version, square_order_id, status, tax_state) VALUES (?, ?, 1, ?, 'created', ?)`)
    .run(`key-${orderId}`, `cart-${orderId}`, orderId, taxState);
  squareOrder(orderId, shipState);
}

/** POST a signed payment.updated COMPLETED, each with a new event id as Square's repeats have. */
async function paymentCompleted(orderId: string) {
  const body = JSON.stringify({
    type: 'payment.updated', event_id: `ev-${++eventSeq}`,
    data: { type: 'payment', id: `PAY-${orderId}`, object: { payment: { id: `PAY-${orderId}`, order_id: orderId, status: 'COMPLETED' } } },
  });
  const sig = createHmac('sha256', SIG_KEY).update(HOOK_URL + body).digest('base64');
  return webhooks.request('/api/webhooks/square', {
    method: 'POST', body, headers: { 'content-type': 'application/json', 'x-square-hmacsha256-signature': sig },
  }, env);
}

// The tax emails only: a bag order also sends the studio its "New paid order" email (src/lib/paid-set-orders.ts).
const studioMails = () => mails.filter((m) => m.to.includes(STUDIO_EMAIL) && m.subject.startsWith('Tax may need a correction'));

// Bug: a bag taxed for CT and shipped to NY was never flagged. A repeated webhook (new event id) must not send a second.
test('a CT-taxed bag shipped to NY emails the studio once, with the reference, both states and the correction note', async () => {
  bagOrder('O-ct-ny', 'CT', 'New York');
  assert.equal((await paymentCompleted('O-ct-ny')).status, 200);
  assert.equal(studioMails().length, 1, 'one studio email');
  const [mail] = studioMails();
  for (const part of [mail.subject, mail.html, mail.text ?? '']) {
    assert.match(part, /O-ct-ny/);
    assert.ok(!part.includes('—'), `em dash in: ${part}`);
  }
  assert.match(mail.text ?? '', /State used for the tax: CT/);
  assert.match(mail.text ?? '', /Shipping state on Square: NY/);
  assert.match(mail.text ?? '', /The tax may need a correction\. No refund or charge was made\./);

  assert.equal((await paymentCompleted('O-ct-ny')).status, 200);
  assert.equal(studioMails().length, 1, 'a repeated webhook sent a second studio email');
});

// Catches: a failed studio send that keeps its tax_state_emails claim, so Square's retry sends nothing and one Resend outage loses the email for good.
test('a failed studio send releases the claim and the retried webhook sends the email', async () => {
  bagOrder('O-fail', 'CT', 'NY');
  failStudioSends = 1;
  assert.equal((await paymentCompleted('O-fail')).status, 500, 'a failed send must fail the webhook so Square retries');
  assert.equal(studioMails().length, 0);
  assert.equal(sql.prepare(`SELECT COUNT(*) AS n FROM tax_state_emails WHERE square_order_id = 'O-fail'`).get()?.n, 0, 'claim kept after a failed send');

  assert.equal((await paymentCompleted('O-fail')).status, 200);
  assert.equal(studioMails().length, 1, 'the retried webhook did not send the studio email');
});

// Bug guard: NY to CO changes no tax (neither is CT), so the studio must not be emailed.
test('a same-side change (NY to CO) sends no studio email', async () => {
  bagOrder('O-ny-co', 'NY', 'CO');
  assert.equal((await paymentCompleted('O-ny-co')).status, 200);
  assert.equal(studioMails().length, 0);
});

// Catches: a custom order's state (kept in its brief by Confirm) not read, so an NY-taxed set shipped to CT goes unflagged.
test('a confirmed custom order taxed NY and shipped to CT emails the studio', async () => {
  sql.prepare(`INSERT INTO custom_orders (id, email, brief_json, status, confirmed_at, square_order_id) VALUES ('FOTHY-CO-1', ?, '{"state":"NY"}', 'confirmed', 1000, 'O-co')`).run(BUYER);
  squareOrder('O-co', 'CT');
  assert.equal((await paymentCompleted('O-co')).status, 200);
  assert.equal(studioMails().length, 1);
  assert.match(studioMails()[0].text ?? '', /State used for the tax: NY[\s\S]*Shipping state on Square: CT/);
});
