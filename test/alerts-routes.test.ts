// Studio phone alerts (issue #14) as the real routes and webhook send them: each of
// quote request, paid subscription brief (style quiz), contact message, paid order,
// subscription activated and gift bought makes one Pushover POST beside its emails,
// with no customer email or phone in it, and none with the secrets unset. The .tsx
// routes use extensionless imports Node cannot load, so the three route files are
// bundled once with esbuild and driven with app.request(), over the in-memory D1.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { build } from 'esbuild';
import { addUser, memoryDb } from './helpers/memory-db.ts';
import { signedIn } from './helpers/signed-in.ts';

type App = { request: (path: string, init: RequestInit, env: object, ctx: object) => Promise<Response> };
const apps: Record<string, App> = {};

const PUSHOVER = 'https://api.pushover.net/1/messages.json';
const RESEND = 'https://api.resend.com/emails';
const HOOK_URL = 'https://example.test/api/webhooks/square';
const HOOK_KEY = 'hook-key';
const SECRETS = { PUSHOVER_APP_TOKEN: 'app-token', PUSHOVER_USER_KEY: 'group-key' };
/** Customer details every case submits or Square returns; none may reach an alert. */
const PRIVATE = ['ana@example.test', '5551234567', '12 Elm St', 'friend@example.test', 'bea@example.test', 'Lopez'];

let alerts: Record<string, string>[] = [];
/** When set, Pushover's reply waits on this barrier, which call() releases once the response is back. */
let holdAlert: Promise<void> | null = null;
let releaseAlert = () => {};
/** The order of "response" and "alert-done" in a held call. */
let events: string[] = [];
let mails: { to: string[]; subject: string }[] = [];
/** Square replies by path (GET, and the gift card POSTs a paid Gift a Set makes, #24). */
const square: Record<string, object> = {
  '/v2/orders/ORD1': { order: {
    id: 'ORD1', total_money: { amount: 5498, currency: 'USD' },
    line_items: [{ catalog_object_id: 'VAR1', quantity: '2' }, { name: 'Standard shipping', quantity: '1' }],
    fulfillments: [{ shipment_details: { recipient: { display_name: 'Ana Lopez', email_address: 'ana@example.test', phone_number: '5551234567' } } }],
  } },
  '/v2/orders/GIFT1': { order: {
    id: 'GIFT1', line_items: [{ base_price_money: { amount: 4500 } }],
    metadata: { fothy_kind: 'gift_set', gift_recipient_email: 'friend@example.test', gift_recipient_name: 'Friend Lopez', gift_sender_name: 'Ana Lopez', gift_message: 'Enjoy', gift_deliver_on: '' },
    tenders: [{ type: 'CARD', payment_id: 'PAY2', card_details: { card: { fingerprint: 'sq-1-FP' } } }],
  } },
  '/v2/gift-cards': { gift_card: { id: 'GC-1', gan: '7783000000000000', state: 'PENDING' } },
  '/v2/gift-cards/activities': { gift_card_activity: { id: 'GCA-1' } },
  '/v2/customers/C1': { customer: { given_name: 'Bea', email_address: 'bea@example.test' } },
};
const PLAN_OBJECTS: Record<string, object[]> = {
  SUBSCRIPTION_PLAN: [{ id: 'P1', type: 'SUBSCRIPTION_PLAN', subscription_plan_data: { name: 'Classic Plan' } }],
  SUBSCRIPTION_PLAN_VARIATION: [{
    id: 'V1', type: 'SUBSCRIPTION_PLAN_VARIATION',
    subscription_plan_variation_data: { name: 'Monthly', subscription_plan_id: 'P1', phases: [{ cadence: 'MONTHLY', recurring_price_money: { amount: 4000, currency: 'USD' } }] },
  }],
};
const realFetch = globalThis.fetch;
const realWarn = console.warn;
const realLog = console.log;

before(async () => {
  const out = await build({
    entryPoints: ['src/routes/custom-order.tsx', 'src/routes/subscriptions.tsx', 'src/routes/webhooks-square.ts'],
    bundle: true, format: 'esm', platform: 'node', write: false, outdir: 'out', logLevel: 'silent',
  });
  for (const name of ['custom-order', 'subscriptions', 'webhooks-square']) {
    const file = out.outputFiles.find((f) => f.path.endsWith(`${name}.js`));
    assert.ok(file, `no bundle for ${name}`);
    apps[name] = (await import(`data:text/javascript;base64,${Buffer.from(file.text).toString('base64')}`)).default as App;
  }
  apps['custom-order'] = signedIn(apps['custom-order']);
  console.warn = () => {};
  console.log = () => {};
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === PUSHOVER) {
      alerts.push(Object.fromEntries(init?.body as URLSearchParams));
      if (!holdAlert) return Response.json({ status: 1 });
      // Held: Pushover answers only once the route has responded (or the 5 s abort fires).
      const signal = init?.signal;
      return new Promise<Response>((resolve, reject) => {
        holdAlert!.then(() => { events.push('alert-done'); resolve(Response.json({ status: 1 })); });
        signal?.addEventListener('abort', () => { events.push('alert-aborted'); reject(new Error('aborted')); });
      });
    }
    if (url === RESEND) {
      mails.push(JSON.parse(String(init?.body ?? '{}')));
      return Response.json({ id: 'e1' });
    }
    const u = new URL(url);
    if (u.pathname === '/v2/catalog/list') return Response.json({ objects: PLAN_OBJECTS[u.searchParams.get('types') ?? ''] ?? [] });
    const reply = square[u.pathname];
    // 404, not 5xx: squareFetch retries 5xx with backoff (any unstubbed Square call).
    return reply ? Response.json(reply) : new Response('not stubbed', { status: 404 });
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
  console.warn = realWarn;
  console.log = realLog;
});

/** One request with a fresh in-memory D1, waiting for its waitUntil work. */
async function call(app: string, path: string, init: RequestInit, secrets: object = SECRETS, seed?: (sql: ReturnType<typeof memoryDb>['sql']) => void) {
  alerts = [];
  mails = [];
  const { sql, db } = memoryDb();
  // /custom-order is behind requireAuth: its signed-in account (signedIn's id 1) must exist.
  if (app === 'custom-order') addUser(sql, 'ana@example.test');
  seed?.(sql);
  const kv = { get: async () => null, put: async () => undefined, delete: async () => undefined };
  const env = {
    DB: db, CACHE: kv, SESSIONS: kv, SITE_ORIGIN: 'https://example.test',
    EMAIL_FROM: 'noreply@example.test', EMAIL_FROM_NAME: 'Test', RESEND_API_KEY: 'k',
    SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't',
    SQUARE_WEBHOOK_SIGNATURE_KEY: HOOK_KEY, WEBHOOK_NOTIFICATION_URL: HOOK_URL, SQUARE_LOCATION_ID: 'L1',
    ...secrets,
  };
  const pending: Promise<unknown>[] = [];
  const res = await apps[app].request(path, init, env, { waitUntil: (p: Promise<unknown>) => pending.push(p), passThroughOnException() {} });
  events.push('response');
  releaseAlert();
  await Promise.all(pending);
  return res;
}

function post(fields: Record<string, string>): RequestInit {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  return { method: 'POST', body };
}

function hook(type: string, object: object): RequestInit {
  const body = JSON.stringify({ event_id: `ev-${type}`, type, created_at: '2026-12-10T00:00:00Z', data: { object } });
  const sig = createHmac('sha256', HOOK_KEY).update(HOOK_URL + body).digest('base64');
  return { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-square-hmacsha256-signature': sig } };
}

/** The one alert the case sent, checked for the secrets and for no customer detail. */
function oneAlert(): Record<string, string> {
  assert.equal(alerts.length, 1, `expected one Pushover POST, got ${JSON.stringify(alerts)}`);
  const a = alerts[0];
  assert.equal(a.token, 'app-token');
  assert.equal(a.user, 'group-key');
  for (const p of PRIVATE) assert.ok(!JSON.stringify(a).includes(p), `alert leaks ${p}: ${JSON.stringify(a)}`);
  return a;
}

const ORDER = { firstName: 'Ana', lastName: 'Lopez', email: 'ana@example.test', phone: '5551234567', state: 'CT', shape: 'Almond', length: 'Medium' };

// Catches: a quote request reaching only the inbox, or the alert replacing the two emails.
test('quote request: one "Quote request" alert with name, ref, shape, length, and both emails', async () => {
  await call('custom-order', '/submit', post(ORDER));
  const a = oneAlert();
  assert.equal(a.title, 'Quote request');
  assert.match(a.message, /^Ana asked for a quote\. Ref FOTHY-CO-\w+\. Shape: Almond\. Length: Medium\.$/);
  assert.equal(a.url, 'https://example.test/admin/orders');
  assert.equal(mails.length, 2);
});

// Catches: a form awaiting the alert inline instead of in waitUntil, so the customer's
// response waits on Pushover. The Pushover reply is held on a barrier that is released
// only after the response returns; an inline await responds only after the alert ends
// (at the 5 s abort), so the order reads alert-aborted before response.
const FORMS: [string, string, Record<string, string>][] = [
  ['custom-order', '/submit', ORDER],
  ['subscriptions', '/contact', { name: 'Ana', email: 'ana@example.test', message: 'Hi' }],
];
for (const [app, path, fields] of FORMS) {
  test(`${app} ${path}: responds before the alert finishes`, async () => {
    events = [];
    holdAlert = new Promise<void>((r) => { releaseAlert = r; });
    try {
      await call(app, path, post(fields));
    } finally {
      holdAlert = null;
      releaseAlert = () => {};
    }
    assert.equal(alerts.length, 1);
    assert.deepEqual(events, ['response', 'alert-done']);
  });
}

// Catches: the site calling Pushover when the owner has not set the secrets.
test('secrets unset: no Pushover call, emails still sent', async () => {
  await call('custom-order', '/submit', post(ORDER), {});
  assert.equal(alerts.length, 0);
  assert.equal(mails.length, 2);
});

// Catches: a paid quiz plan reaching only the inbox, the street address in the alert,
// the emails not sent from the payment webhook (they no longer go at submit, #5), or
// the quiz order getting the shop's cart confirmation and "Paid order" alert instead.
test('paid style quiz order webhook: one "Subscription brief" alert, studio and customer emails', async () => {
  const answers = { mode: 'techpick', shape: 'Almond', length: 'Short', type: 'design', tone: '', design: 'bold', scope: 'all', colors: 'pinks', phone: '5551234567', first: 'Ana', last: 'Lopez', street: '12 Elm St', apt: '', city: 'Hartford', state: 'CT', zip: '06103' };
  let sqlRef: ReturnType<typeof memoryDb>['sql'] | undefined;
  const res = await call('webhooks-square', '/api/webhooks/square', hook('payment.updated', { payment: { id: 'PAY3', order_id: 'QORD1', status: 'COMPLETED' } }), SECRETS, (sql) => {
    sqlRef = sql;
    sql.prepare(`INSERT INTO style_quiz_orders (id, email, tier, commitment, shipping, amount_cents, answers_json, square_order_id, status) VALUES ('q1', 'ana@example.test', 'luxe', 6, 'rush', 28499, ?, 'QORD1', 'link_created')`).run(JSON.stringify(answers));
    sql.exec(`INSERT INTO checkout_attempts (idempotency_key, cart_id, cart_version, square_order_id, status) VALUES ('q1', 'quiz:q1', 0, 'QORD1', 'created')`);
  });
  assert.equal(res.status, 200);
  const a = oneAlert();
  assert.equal(a.title, 'Subscription brief');
  assert.equal(a.message, 'Ana paid for a subscription brief. Luxe Plan, 6 months.');
  assert.deepEqual(mails.map((m) => m.to).sort(), [['FromOurHandToYours.CT@gmail.com'], ['ana@example.test']].sort());
  assert.equal((sqlRef!.prepare(`SELECT status FROM style_quiz_orders WHERE id = 'q1'`).get() as { status: string }).status, 'paid');
});

// Catches: the contact message body or the sender's email reaching Pushover.
test('contact message: one "Contact message" alert with the first name only', async () => {
  await call('subscriptions', '/contact', post({ name: 'Ana Lopez', email: 'ana@example.test', message: 'Secret body text' }));
  const a = oneAlert();
  assert.equal(a.title, 'Contact message');
  assert.equal(a.message, 'New message from Ana. The full message is in the studio inbox.');
  assert.ok(!a.message.includes('Secret body'));
  assert.equal(mails.length, 1);
});

// Catches: a paid order telling only the buyer, or the alert failing the order confirmation.
test('paid order webhook: one "Paid order" alert with total, first name, items and reference', async () => {
  const res = await call('webhooks-square', '/api/webhooks/square', hook('payment.updated', { payment: { id: 'PAY1', order_id: 'ORD1', status: 'COMPLETED' } }), SECRETS, (sql) => {
    sql.exec(`INSERT INTO carts (id, email, subtotal_cents) VALUES ('cart1', 'ana@example.test', 4999)`);
    sql.exec(`INSERT INTO checkout_attempts (idempotency_key, cart_id, cart_version, square_order_id) VALUES ('k1', 'cart1', 1, 'ORD1')`);
  });
  assert.equal(res.status, 200);
  const a = oneAlert();
  assert.equal(a.title, 'Paid order');
  assert.equal(a.message, '$54.98 from Ana. 2 items. Ref ORD1.');
  assert.equal(a.url, 'https://app.squareup.com/dashboard/orders/overview/ORD1');
  // The buyer's thank-you, then the studio's "New paid order" email (src/lib/paid-set-orders.ts).
  assert.deepEqual(mails.map((m) => m.to), [['ana@example.test'], ['FromOurHandToYours.CT@gmail.com']]);
});

// Issue #9: catches the buyer's order confirmation subject carrying an em dash. Since #23
// the buyer's thank-you (src/lib/buyer-emails.ts) is the one confirmation a set order gets
// (the studio's own "New paid order" email goes to the studio, src/lib/paid-set-orders.ts).
test('paid order webhook: the order confirmation subject has no em dash', async () => {
  await call('webhooks-square', '/api/webhooks/square', hook('payment.updated', { payment: { id: 'PAY2', order_id: 'ORD1', status: 'COMPLETED' } }), {}, (sql) => {
    sql.exec(`INSERT INTO carts (id, email, subtotal_cents) VALUES ('cart1', 'ana@example.test', 4999)`);
    sql.exec(`INSERT INTO checkout_attempts (idempotency_key, cart_id, cart_version, square_order_id) VALUES ('k1', 'cart1', 1, 'ORD1')`);
  });
  assert.deepEqual(mails.filter((m) => m.to.includes('ana@example.test')).map((m) => m.subject), ['Thank you for your purchase']);
});

// Bug (issue #47): a paid guest bag (no carts row, as no email was captured) got no
// checked_out_at, so it kept showing the bought set; src/lib/cart.ts loadCart reads this mark.
test('paid order webhook: a guest cart with no carts row is marked checked out', async () => {
  let seeded: ReturnType<typeof memoryDb>['sql'] | undefined;
  await call('webhooks-square', '/api/webhooks/square', hook('payment.updated', { payment: { id: 'PAY1', order_id: 'ORD1', status: 'COMPLETED' } }), {}, (sql) => {
    seeded = sql;
    sql.exec(`INSERT INTO checkout_attempts (idempotency_key, cart_id, cart_version, square_order_id) VALUES ('k1', 'guestcart1', 1, 'ORD1')`);
  });
  const row = seeded?.prepare(`SELECT checked_out_at FROM carts WHERE id = 'guestcart1'`).get() as { checked_out_at: number | null } | undefined;
  assert.ok(row?.checked_out_at, `carts row of guestcart1 after the ORD1 payment webhook: ${JSON.stringify(row)}`);
});

// Catches: a Square subscription activation telling nobody at the studio.
test('subscription.created webhook: one "Subscription activated" alert with plan and first name', async () => {
  const res = await call('webhooks-square', '/api/webhooks/square', hook('subscription.created', { subscription: { id: 'SUB1', customer_id: 'C1', plan_variation_id: 'V1' } }));
  assert.equal(res.status, 200);
  const a = oneAlert();
  assert.equal(a.title, 'Subscription activated');
  assert.equal(a.message, 'Classic Plan (Monthly) for Bea.');
});

// Catches: a paid gift set telling the studio only by email, or the alert carrying names.
test('gift bought webhook: one "Gift bought" alert with type and amount, emails unchanged', async () => {
  const res = await call('webhooks-square', '/api/webhooks/square', hook('payment.updated', { payment: { id: 'PAY2', order_id: 'GIFT1', status: 'COMPLETED' } }));
  assert.equal(res.status, 200);
  const a = oneAlert();
  assert.equal(a.title, 'Gift bought');
  assert.equal(a.message, 'Gift set paid: $45.00.');
  assert.ok(!a.message.includes('Ana') && !a.message.includes('Friend'));
  assert.equal(mails.length, 2, 'recipient email and studio "Gift paid" email');
});
