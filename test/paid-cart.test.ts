// Issue #47: the payment webhook set carts.checked_out_at, but the bag never read it, so after
// a paid order /cart, the header count (/cart/contents) and /checkout still held the bought
// set. The cart and checkout routes run with app.request() over the in-memory D1 (real
// migrations) and KV; markCartPaid is the webhook's call, run on its own here (that the
// webhook makes it is checked in test/alerts-routes.test.ts).
import '../scripts/ts-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryDb } from './helpers/memory-db.ts';
import { memoryKv } from './helpers/memory-kv.ts';

const { markCartPaid } = await import('../src/lib/cart.ts');
const { saveCartGift } = await import('../src/lib/cart-gift.ts');
const cartApp = (await import('../src/routes/cart.tsx')).default;
const checkoutApp = (await import('../src/routes/checkout.tsx')).default;

const CATALOG = {
  schemaVersion: 2, version: 1, fetchedAt: Date.now(), categories: [], imageById: {},
  items: [{
    id: 'I1', name: 'Ruby Set', imageIds: [], categoryIds: [], isArchived: false, updatedAt: '', ecomVisible: true,
    variations: [
      { id: 'V1', itemId: 'I1', name: 'Medium', priceCents: 2999, currency: 'USD', ordinal: 0 },
      { id: 'V2', itemId: 'I1', name: 'Large', priceCents: 2999, currency: 'USD', ordinal: 1 },
      { id: 'V3', itemId: 'I1', name: 'Small', priceCents: 2999, currency: 'USD', ordinal: 2 },
    ],
  }],
};
const CTX = { waitUntil: () => {}, passThroughOnException: () => {} };
const LINK_AT = 1_800_000_000; // the checkout attempt's created_at, in seconds
const CART = 'cart_paid_0123456789abcdef';

/**
 * One bag holding the bought line V1 (added before the link was made) and, with `afterLink`,
 * V2 (added after it), with a checkout attempt for ORD1 in `status`. A fresh D1 and KV for each case.
 */
function setup(status: 'created' | 'completed', afterLink: boolean) {
  const { sql, db } = memoryDb();
  const kv = memoryKv({ 'catalog:current': JSON.stringify(CATALOG) });
  const items = [{ variation_id: 'V1', qty: 1, added_at: (LINK_AT - 60) * 1000 }];
  if (afterLink) items.push({ variation_id: 'V2', qty: 1, added_at: (LINK_AT + 5) * 1000 });
  kv.data.set(`cart:${CART}`, JSON.stringify({ id: CART, version: 2, created_at: 0, updated_at: 0, items }));
  sql.prepare(`INSERT INTO checkout_attempts (idempotency_key, cart_id, cart_version, square_order_id, status, created_at) VALUES ('k1', ?, 1, 'ORD1', ?, ?)`)
    .run(CART, status, LINK_AT);
  const env = { DB: db, CACHE: kv, SESSIONS: kv, SITE_ORIGIN: 'https://example.test', SQUARE_LOCATION_ID: 'L1', EMAIL_FROM_NAME: 'Fothy' };
  return { sql, db, kv, env };
}

type App = { request: (path: string, init: RequestInit, env: object, ctx: object) => Promise<Response> };
const get = (app: App, path: string, env: object, cartId = CART) =>
  app.request(path, { headers: { Cookie: `__Host-cart=${cartId}`, Accept: 'application/json' } }, env, CTX);
const count = async (env: object, cartId = CART) => (await (await get(cartApp, '/contents', env, cartId)).json()).item_count;

// Bug: the webhook's UPDATE reached only a cart with a carts row, which a guest who never
// gave an email does not have, so the paid mark was lost.
test('markCartPaid marks a guest cart with no carts row and leaves a quiz attempt without one', async () => {
  const { sql, db } = setup('completed', false);
  sql.exec(`INSERT INTO checkout_attempts (idempotency_key, cart_id, cart_version, square_order_id, status) VALUES ('q1', 'quiz:q1', 0, 'QORD1', 'completed')`);
  await markCartPaid(db, 'ORD1');
  await markCartPaid(db, 'QORD1');
  const rows = sql.prepare(`SELECT id, checked_out_at IS NOT NULL AS paid FROM carts`).all();
  assert.deepEqual(rows.map((r) => ({ ...r })), [{ id: CART, paid: 1 }], 'carts after markCartPaid(ORD1) and (QORD1)');
});

// Bug: a paid cart still showed the bought set on /cart, in the header count and on /checkout.
test('a paid cart reads empty on /cart, /cart/contents and /checkout, and its blob stays', async () => {
  const { db, kv, env } = setup('completed', false);
  const before = kv.data.get(`cart:${CART}`);
  await markCartPaid(db, 'ORD1');
  assert.match(await (await get(cartApp, '/', env)).text(), /Empty for now\./, 'GET /cart of the paid cart');
  assert.equal(await count(env), 0, 'GET /cart/contents of the paid cart');
  const co = await get(checkoutApp, '/?mode=guest', env);
  assert.equal(co.status, 303, 'GET /checkout of the paid cart');
  assert.equal(co.headers.get('location'), '/cart', 'GET /checkout of the paid cart');
  assert.equal(kv.data.get(`cart:${CART}`), before, 'the paid cart blob after the reads');
});

// Bug (review E1): a line added between the payment and the webhook dropped out of the bag
// and the header count until the buyer changed the bag again.
test('a line added after the paid link shows on the first read, in a new cart under a new cookie', async () => {
  const { db, kv, env } = setup('completed', true);
  const before = kv.data.get(`cart:${CART}`);
  await markCartPaid(db, 'ORD1');
  const res = await get(cartApp, '/contents', env);
  const body = await res.json() as { item_count: number; lines: { variation_id: string }[] };
  assert.deepEqual(body.lines.map((l) => l.variation_id), ['V2'], 'GET /cart/contents of the paid cart with V2 added after the link');
  assert.equal(body.item_count, 1, 'GET /cart/contents of the paid cart with V2 added after the link');
  const fresh = /__Host-cart=([A-Za-z0-9_-]+)/.exec(res.headers.get('set-cookie') ?? '')?.[1];
  assert.ok(fresh && fresh !== CART, `GET /cart/contents of the paid cart set-cookie: ${res.headers.get('set-cookie')}`);
  assert.equal(await count(env, fresh), 1, 'GET /cart/contents of the new cart');
  assert.equal(kv.data.get(`cart:${CART}`), before, 'the paid cart blob after the read');
});

// Bug: the next add went into the paid cart, under the same cookie.
test('the next add starts a new cart under a new cookie with the after-link line, not the bought line or the gift', async () => {
  const { db, kv, env } = setup('completed', true);
  await saveCartGift(db, CART, { sender_name: 'Ana', recipient_name: 'Bea', recipient_email: 'bea@example.test', deliver_on: null, gift_message: 'Hi' });
  const before = kv.data.get(`cart:${CART}`);
  await markCartPaid(db, 'ORD1');
  const res = await cartApp.request('/add', { method: 'POST', body: new URLSearchParams({ variation_id: 'V3', quantity: '1' }), headers: { Cookie: `__Host-cart=${CART}`, 'content-type': 'application/x-www-form-urlencoded' } }, env, CTX);
  assert.equal(res.status, 303, 'POST /cart/add on the paid cart');
  const fresh = /__Host-cart=([A-Za-z0-9_-]+)/.exec(res.headers.get('set-cookie') ?? '')?.[1];
  assert.ok(fresh && fresh !== CART, `POST /cart/add on the paid cart set-cookie: ${res.headers.get('set-cookie')}`);
  const items = JSON.parse(kv.data.get(`cart:${fresh}`) ?? '{}').items.map((i: { variation_id: string; qty: number }) => [i.variation_id, i.qty]);
  assert.deepEqual(items, [['V2', 1], ['V3', 1]], 'the new cart: V2 added after the paid link, V3 just added');
  assert.equal(kv.data.get(`cart:${CART}`), before, 'the paid cart blob after the add');
  const bag = await (await cartApp.request('/', { headers: { Cookie: `__Host-cart=${fresh}`, Accept: 'text/html' } }, env, CTX)).text();
  assert.doesNotMatch(bag, /data-cart-gift-box checked/, 'GET /cart of the new cart: the paid cart\'s gift is not carried');
  assert.doesNotMatch(bag, /bea@example\.test/, 'GET /cart of the new cart');
});

// Guard: a buyer who opened Square and came back without paying keeps the bag and the cookie.
test('an unpaid cart after a created link keeps its items and its cookie on the next add', async () => {
  const { env } = setup('created', true);
  assert.equal(await count(env), 2, 'GET /cart/contents of the unpaid cart');
  const res = await cartApp.request('/add', { method: 'POST', body: new URLSearchParams({ variation_id: 'V3', quantity: '1' }), headers: { Cookie: `__Host-cart=${CART}`, 'content-type': 'application/x-www-form-urlencoded' } }, env, CTX);
  assert.equal(res.headers.get('set-cookie'), null, 'POST /cart/add on the unpaid cart');
  assert.equal(await count(env), 3, 'GET /cart/contents of the unpaid cart after the add');
});

// Guard: emptying the bag must not lose the thank-you, which finds the order by the cart cookie.
test('/checkout/return still confirms the order after the paid cart is read', async () => {
  const { db, env } = setup('completed', false);
  await markCartPaid(db, 'ORD1');
  assert.equal(await count(env), 0, 'GET /cart/contents of the paid cart');
  const page = await (await get(checkoutApp, '/return?orderId=ORD1', env)).text();
  assert.match(page, /Your order has been confirmed\./, 'GET /checkout/return?orderId=ORD1 with the paid cart cookie');
});
