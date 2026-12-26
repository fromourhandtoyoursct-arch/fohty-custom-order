// #32 slice 1: /custom-order and /style-quiz need a signed-in account (requireAuth on
// GET / and POST /submit of both), while their /thanks pages, guest checkout of a set
// and POST /subscriptions/gift stay open. Driven through the whole Worker
// (src/index.ts), so authLoader reads a real session row and requireAuth answers as the
// site mounts it; over the in-memory D1 (real migrations) and KV of test/helpers.
// Imports the loader hooks first, as test/admin-orders.test.ts does.
import '../scripts/ts-hooks.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { memoryDb, signIn } from './helpers/memory-db.ts';
import { memoryKv } from './helpers/memory-kv.ts';

const { default: worker } = await import('../src/index.ts');

const ORIGIN = 'https://shop.example.test';
const RESEND = 'https://api.resend.com/emails';
const LINK = '/v2/online-checkout/payment-links';
const PAY_URL = 'https://square.link/u/pay1';
const CART_ID = 'cartid_0123456789abcdef';
const EMAIL = 'ana@example.test';

const realFetch = globalThis.fetch;
const realWarn = console.warn;
const realLog = console.log;
/** Emails and Square payment links the last visit() sent. */
let mails: unknown[] = [];
let links: unknown[] = [];

before(() => {
  console.warn = () => {};
  console.log = () => {};
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === RESEND) { mails.push(JSON.parse(String(init?.body ?? '{}'))); return Response.json({ id: 'e1' }); }
    const path = new URL(url).pathname;
    if (path === LINK) {
      links.push(JSON.parse(String(init?.body ?? '{}')));
      return Response.json({ payment_link: { id: 'PL1', url: PAY_URL, order_id: 'SQ1', created_at: 'now' } });
    }
    // Checkout re-reads the bag's set from Square (hydrateCartForCheckout).
    if (path === '/v2/catalog/object/V1') return Response.json(SET);
    // 404, not 5xx: squareFetch retries 5xx with backoff (any other Square call).
    return new Response('not stubbed', { status: 404 });
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
  console.warn = realWarn;
  console.log = realLog;
});

/** One set as Square's catalog returns it: the variation V1 of the item I1, for sale at L1. */
const SET = {
  object: {
    id: 'V1', type: 'ITEM_VARIATION', present_at_all_locations: true,
    item_variation_data: { item_id: 'I1', name: 'Medium', pricing_type: 'FIXED_PRICING', price_money: { amount: 2999, currency: 'USD' } },
  },
  related_objects: [{ id: 'I1', type: 'ITEM', item_data: { name: 'Ruby Set' } }],
};

/** One shop: a fresh D1 and a KV holding a bag with one set. */
function shop() {
  const { sql, db } = memoryDb();
  const cache = memoryKv({
    [`cart:${CART_ID}`]: JSON.stringify({ id: CART_ID, version: 1, created_at: 0, updated_at: 0, items: [{ variation_id: 'V1', qty: 1, added_at: 0 }] }),
  });
  const env = {
    DB: db, CACHE: cache, SESSIONS: cache, SITE_ORIGIN: ORIGIN, EMAIL_FROM: 'noreply@example.test', EMAIL_FROM_NAME: 'Test', RESEND_API_KEY: 'k',
    SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't', SQUARE_LOCATION_ID: 'L1', SQUARE_CT_TAX_ID: 'TAX-CT',
  };
  /** A request as a browser sends it: the CSRF cookie and header, the bag, and the session when signed in. */
  const visit = async (path: string, opts: { session?: string; form?: Record<string, string>; accept?: string } = {}) => {
    mails = [];
    links = [];
    const cookie = `__Host-csrf=csrftok; __Host-cart=${CART_ID}${opts.session ? `; __Host-session=${opts.session}` : ''}`;
    const headers: Record<string, string> = { cookie, accept: opts.accept ?? 'text/html', 'x-csrf-token': 'csrftok' };
    let body: FormData | undefined;
    if (opts.form) {
      body = new FormData();
      for (const [k, v] of Object.entries(opts.form)) body.set(k, v);
    }
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => pending.push(p), passThroughOnException() {}, props: {} };
    const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { method: body ? 'POST' : 'GET', headers, body }), env as never, ctx as never);
    await Promise.all(pending);
    return res;
  };
  return { sql, visit };
}

const ORDER = { firstName: 'Ana', lastName: 'B', email: EMAIL, state: 'CT', shape: 'Almond' };
const QUIZ = {
  email: EMAIL, first: 'Ana', last: 'B', commitment: '3', shape: 'Almond', length: 'Short', type: 'solid', tone: 'neutral',
  colors: 'pinks', street: '12 Elm St', city: 'Hartford', state: 'CT', zip: '06103',
};
const rows = (sql: DatabaseSync, table: string) => sql.prepare(`SELECT * FROM ${table}`).all() as Record<string, unknown>[];

// Catches: either order page still open to a signed-out visitor, or sent to /login
// without return_to, so the emailed sign-in link lands on /account instead of the form.
test('signed out: GET /custom-order and /style-quiz answer 303 to /login with return_to', async () => {
  const { visit } = shop();
  for (const page of ['/custom-order', '/style-quiz']) {
    const res = await visit(page);
    assert.equal(res.status, 303, `GET ${page}`);
    assert.equal(res.headers.get('location'), `/login?return_to=${encodeURIComponent(page)}`, `GET ${page}`);
  }
});

// Catches: the form shown to an account with an empty email field, or the account email
// locked (readonly or disabled) so the customer cannot use another address.
test('signed in: both pages answer 200 with the account email prefilled and editable', async () => {
  const { sql, visit } = shop();
  const { token } = await signIn(sql, EMAIL);
  for (const page of ['/custom-order', '/style-quiz']) {
    const res = await visit(page, { session: token });
    assert.equal(res.status, 200, `GET ${page}`);
    const input = (await res.text()).match(/<input[^>]*type="email" [^>]*name="email"[^>]*>|<input[^>]*name="email" [^>]*type="email"[^>]*>/)?.[0] ?? '';
    assert.match(input, new RegExp(`value="${EMAIL}"`), `GET ${page} email field: ${input}`);
    assert.doesNotMatch(input, /readonly|disabled/, `GET ${page} email field: ${input}`);
  }
});

// Catches: a signed-out POST (a form left open after sign-out, or a script) still saving
// an order, emailing the studio and customer, or making a Square pay link; and the quiz
// script's JSON post not getting the 401 auth_required its sign-in message keys on; and a
// plain form post sent to /login with return_to=/…/submit, a path with no GET handler, so
// the emailed sign-in link opens the 404 page instead of the form.
test('signed out: POST /custom-order/submit and /style-quiz/submit save, send and link nothing', async () => {
  const { sql, visit } = shop();
  const co = await visit('/custom-order/submit', { form: ORDER });
  assert.equal(co.status, 303, 'POST /custom-order/submit');
  assert.equal(co.headers.get('location'), `/login?return_to=${encodeURIComponent('/custom-order')}`);
  assert.deepEqual([rows(sql, 'custom_orders').length, mails.length, links.length], [0, 0, 0], 'POST /custom-order/submit: rows, emails, links');
  const quizForm = await visit('/style-quiz/submit', { form: QUIZ });
  assert.equal(quizForm.status, 303, 'POST /style-quiz/submit (form)');
  assert.equal(quizForm.headers.get('location'), `/login?return_to=${encodeURIComponent('/style-quiz')}`);
  const quiz = await visit('/style-quiz/submit', { form: QUIZ, accept: 'application/json' });
  assert.equal(quiz.status, 401, 'POST /style-quiz/submit (JSON)');
  assert.deepEqual(await quiz.json(), { error: 'auth_required' });
  assert.deepEqual([rows(sql, 'style_quiz_orders').length, mails.length, links.length], [0, 0, 0], 'POST /style-quiz/submit: rows, emails, links');
});

// Catches: a signed-in order saved with no user_id (or another account's, as when the
// row was linked by the typed email), or the submit flow itself broken by the guard.
test('signed in: each POST works as before and its row carries the signed-in user_id', async () => {
  const { sql, visit } = shop();
  sql.prepare(`INSERT INTO users (email) VALUES (?)`).run('other@example.test');
  const { userId, token } = await signIn(sql, EMAIL);
  // The typed email is another account's: the row still goes under the signed-in one.
  const co = await visit('/custom-order/submit', { session: token, form: { ...ORDER, email: 'other@example.test' } });
  assert.equal(co.headers.get('location'), '/custom-order/thanks');
  assert.deepEqual(rows(sql, 'custom_orders').map((r) => [r.user_id, r.email]), [[userId, 'other@example.test']]);
  assert.equal(mails.length, 2, 'studio and customer emails');
  const quiz = await visit('/style-quiz/submit', { session: token, form: QUIZ, accept: 'application/json' });
  assert.deepEqual(await quiz.json(), { url: PAY_URL });
  assert.deepEqual(rows(sql, 'style_quiz_orders').map((r) => [r.user_id, r.status]), [[userId, 'link_created']]);
  assert.equal(links.length, 1);
});

// Catches: the guard put on the whole route, so Square's return to /thanks (often in a
// browser with no session) lands on /login instead of the thank-you page.
test('signed out: GET /custom-order/thanks and /style-quiz/thanks answer 200', async () => {
  const { visit } = shop();
  for (const page of ['/custom-order/thanks', '/style-quiz/thanks?plan=classic']) {
    assert.equal((await visit(page)).status, 200, `GET ${page}`);
  }
});

// Catches: the account wall spreading to buying a set as a guest or to gift purchases,
// which the owner keeps open to everyone.
test('signed out: guest checkout of a set and POST /subscriptions/gift reach Square', async () => {
  const { visit } = shop();
  const checkout = await visit('/checkout', {
    form: { email: EMAIL, first_name: 'Ana', last_name: 'B', address: '12 Elm St', city: 'Hartford', state: 'CT', zip: '06103', shipping_method: 'standard' },
  });
  assert.equal(checkout.headers.get('location'), PAY_URL, 'POST /checkout as a guest');
  assert.equal(links.length, 1, 'POST /checkout as a guest');
  const gift = await visit('/subscriptions/gift', {
    form: { kind: 'set', sender_name: 'Ana', sender_email: EMAIL, recipient_name: 'Bea', recipient_email: 'bea@example.test' },
  });
  assert.equal(gift.headers.get('location'), PAY_URL, 'POST /subscriptions/gift');
  assert.equal(links.length, 1, 'POST /subscriptions/gift');
});
