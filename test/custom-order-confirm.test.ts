// The studio's Confirm on /admin/orders (#26, slice 2): a price and ship-by date make one Square pay
// link for the custom order and one confirmation email in the approved wording, once per order, and
// only for the studio. Runs through the whole Worker (session, CSRF) over the in-memory D1 with the
// real migrations, with Square and Resend stubbed. Imports the loader hooks first, so it also runs
// alone with `node --test`.
import '../scripts/ts-hooks.mjs';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { addUser, memoryDb } from './helpers/memory-db.ts';

const { default: worker } = await import('../src/index.ts');
const { STUDIO_EMAIL } = await import('../src/lib/admin.ts');
const { sha256Base64Url } = await import('../src/lib/crypto.ts');

const BUYER = 'casey@example.test';
const ORIGIN = 'https://shop.example.test';
const LINK_URL = 'https://square.link/u/CUSTOM1';
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

/** Bodies POSTed to Square's payment-links endpoint. */
let linkBodies: { order: Record<string, unknown> & { metadata: Record<string, string> } }[] = [];
let mails: { to: string[]; subject: string; text?: string; html?: string }[] = [];
let sql: DatabaseSync;
let env: Record<string, unknown>;

const realFetch = globalThis.fetch;
const realWarn = console.warn;
const realLog = console.log;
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
    // 404, not 5xx: squareFetch retries 5xx with backoff.
    return new Response('not stubbed', { status: 404 });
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
  mails = [];
  const m = memoryDb();
  sql = m.sql;
  env = {
    DB: m.db, CACHE: { get: async () => null }, SITE_ORIGIN: ORIGIN, EMAIL_FROM_NAME: 'Test',
    RESEND_API_KEY: 'k', EMAIL_FROM: 'noreply@example.test', SQUARE_LOCATION_ID: 'L1',
    SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't',
  };
  sql.prepare(`INSERT INTO custom_orders (id, email, status, brief_json, created_at) VALUES ('FOTHY-CO-ABC', ?, 'in-progress', ?, 1000)`)
    .run(BUYER, JSON.stringify({ firstName: 'Casey', lastName: 'Rowe', email: BUYER }));
});

/** Signs a user in the way createSession does: a sessions row keyed by the cookie token's hash. */
async function signIn(email: string): Promise<string> {
  const userId = addUser(sql, email);
  const token = `session-${userId}`;
  sql.prepare(`INSERT INTO sessions (id_hash, user_id, expires_at) VALUES (?, ?, ?)`)
    .run(await sha256Base64Url(token), userId, Math.floor(Date.now() / 1000) + 3600);
  return token;
}

/** The Confirm form as the order card submits it, with the CSRF cookie and field; no session when signed out. */
async function confirm(session: string | null, price = '65.00', shipBy = '2099-01-15') {
  const cookie = `__Host-csrf=fixedcsrftoken${session ? `; __Host-session=${session}` : ''}`;
  const res = await worker.fetch(new Request(`${ORIGIN}/admin/orders/FOTHY-CO-ABC/confirm`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _csrf: 'fixedcsrftoken', price, ship_by: shipBy }).toString(),
  }), env as never, ctx);
  return { status: res.status, body: await res.text() };
}

function savedOrder() {
  return sql.prepare(`SELECT status, price_cents, ship_by, confirmed_at, payment_link_id, square_order_id FROM custom_orders WHERE id = 'FOTHY-CO-ABC'`).get();
}

// Catches: a Confirm that makes no Square link tagged for the custom thank-you, sets a tax of its own,
// or emails anything but the approved wording with the price, ship-by date and link.
test('the studio confirms an order: one tagged pay link and one confirmation email in the approved wording', async () => {
  const made = await confirm(await signIn(STUDIO_EMAIL));
  assert.equal(made.status, 200, made.body);
  assert.ok(made.body.includes(LINK_URL), 'the page shows the link');

  assert.equal(linkBodies.length, 1);
  const order = linkBodies[0].order;
  assert.deepEqual(order.metadata, { fothy_kind: 'custom_order', fothy_custom_order_id: 'FOTHY-CO-ABC' });
  assert.deepEqual(order.pricing_options, { auto_apply_taxes: true });
  assert.ok(!JSON.stringify(linkBodies[0]).includes('"taxes"'), 'no hardcoded tax in the link body');

  assert.equal(mails.length, 1);
  assert.deepEqual(mails[0].to, [BUYER]);
  assert.equal(mails[0].subject, 'Your custom order is confirmed');
  assert.equal(mails[0].text, [
    'Hi Casey,',
    'Good news! We can make your custom set.',
    'Price: $65.00, plus shipping and tax',
    'Ships by: January 15, 2099',
    `To save your spot, please pay within 48 hours: ${LINK_URL}`,
    'We start making your set once payment is received. Custom orders are final sale.',
    'With love,\nFrom Our Hand To Yours',
  ].join('\n\n'));
  assert.ok(mails[0].html?.includes(`<a href="${LINK_URL}"`) && mails[0].html.includes('Pay for my set</a>'), 'the html links "Pay for my set"');

  const row = savedOrder() as Record<string, unknown>;
  assert.equal(row.status, 'confirmed');
  assert.equal(row.price_cents, 6500);
  assert.equal(row.ship_by, '2099-01-15');
  assert.equal(row.payment_link_id, 'PL1');
  assert.equal(row.square_order_id, 'SQ-CUSTOM-1');
  assert.ok(typeof row.confirmed_at === 'number');
});

// Catches: a second press (or a double click) making a second Square link and a second email.
test('a second Confirm on the same order makes no second link and sends no second email', async () => {
  const studio = await signIn(STUDIO_EMAIL);
  assert.equal((await confirm(studio)).status, 200);
  const again = await confirm(studio, '80.00', '2099-02-01');
  assert.equal(again.status, 409, again.body);
  assert.equal(linkBodies.length, 1);
  assert.equal(mails.length, 1);
  assert.equal((savedOrder() as { price_cents: number }).price_cents, 6500, 'the first price stands');
});

// Catches E1: the status dropdown setting a confirmed order back to In progress, which brought the
// Confirm form back and let a second press make a second live Square link and a second email.
test('a confirmed order set back to In progress gets no Confirm form and no second link or email', async () => {
  const studio = await signIn(STUDIO_EMAIL);
  const cookie = `__Host-csrf=fixedcsrftoken; __Host-session=${studio}`;
  assert.equal((await confirm(studio)).status, 200);
  const reset = await worker.fetch(new Request(`${ORIGIN}/admin/orders/FOTHY-CO-ABC/status`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _csrf: 'fixedcsrftoken', status: 'in-progress' }).toString(),
  }), env as never, ctx);
  assert.equal(reset.status, 303);
  const list = await (await worker.fetch(new Request(`${ORIGIN}/admin/orders`, { headers: { cookie } }), env as never, ctx)).text();
  assert.ok(list.includes('FOTHY-CO-ABC'), 'the order is listed');
  assert.ok(!list.includes('/admin/orders/FOTHY-CO-ABC/confirm'), 'no Confirm form on a confirmed order');
  const again = await confirm(studio, '80.00', '2099-02-01');
  assert.equal(again.status, 409, again.body);
  assert.equal(linkBodies.length, 1);
  assert.equal(mails.length, 1);
  assert.equal((savedOrder() as { payment_link_id: string }).payment_link_id, 'PL1', 'the first link stands');
});

// Catches: Confirm open to anyone but the studio, or a refusal that still saves, links or emails.
test('a signed-out visitor and a signed-in customer cannot confirm: nothing saved, no link, no email', async () => {
  const before = savedOrder();
  for (const [who, session] of [['signed out', null], ['customer', await signIn('customer@example.test')]] as const) {
    const res = await confirm(session);
    assert.equal(res.status, 404, `${who}: POST /admin/orders/FOTHY-CO-ABC/confirm`);
  }
  assert.deepEqual(savedOrder(), before);
  assert.equal(linkBodies.length, 0);
  assert.equal(mails.length, 0);
});
