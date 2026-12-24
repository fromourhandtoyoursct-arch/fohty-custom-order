// /admin/orders through the whole Worker (src/index.ts): its security headers,
// CSRF and session middleware and its 404 page, over the in-memory D1 with the
// real migrations. Imports the loader hooks of scripts/ts-hooks.mjs first, so it
// also runs alone with `node --test`; the Worker is imported after them, as
// static imports would resolve its extensionless imports before the hooks register.
import '../scripts/ts-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { addUser, memoryDb } from './helpers/memory-db.ts';

const { default: worker } = await import('../src/index.ts');
const { STUDIO_EMAIL } = await import('../src/lib/admin.ts');
const { sha256Base64Url } = await import('../src/lib/crypto.ts');

const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

/** A visitor: a fixed CSRF cookie, so two pages differ only by what the route renders. */
function visitor(db: D1Database, session?: string) {
  // CACHE: an empty KV, so the lockdown switch (site:locked) reads as open.
  const env = { DB: db, CACHE: { get: async () => null }, SITE_ORIGIN: 'https://shop.example.test', EMAIL_FROM_NAME: 'From Our Hand To Yours' };
  const cookie = `__Host-csrf=fixedcsrftoken${session ? `; __Host-session=${session}` : ''}`;
  return async (path: string) => {
    const res = await worker.fetch(new Request(`https://shop.example.test${path}`, { headers: { cookie } }), env as never, ctx);
    return { status: res.status, cache: res.headers.get('cache-control'), body: await res.text() };
  };
}

/** Signs a user in the way createSession does: a sessions row keyed by the cookie token's hash. */
async function signIn(sql: DatabaseSync, email: string): Promise<string> {
  const userId = addUser(sql, email);
  const token = `session-${userId}`;
  sql.prepare(`INSERT INTO sessions (id_hash, user_id, expires_at) VALUES (?, ?, ?)`)
    .run(await sha256Base64Url(token), userId, Math.floor(Date.now() / 1000) + 3600);
  return token;
}

function addOrder(sql: DatabaseSync, id: string, createdAt: number, brief: unknown) {
  const json = typeof brief === 'string' ? brief : JSON.stringify(brief);
  sql.prepare(`INSERT INTO custom_orders (id, email, brief_json, created_at) VALUES (?, 'c@example.test', ?, ?)`)
    .run(id, json, createdAt);
}

// Catches: a gate that shows signed-out visitors, or a signed-in customer, a
// different page (a login redirect, a 403, a "not allowed" text) that hints the page exists.
test('/admin/orders is the plain 404 of an unknown URL for a signed-out visitor and a non-studio user', async () => {
  const { sql, db } = memoryDb();
  addOrder(sql, 'FOTHY-CO-HIDDEN', 1_000, { firstName: 'Hidden' });
  const customer = await signIn(sql, 'customer@example.test');
  for (const [who, get] of [['signed out', visitor(db)], ['customer', visitor(db, customer)]] as const) {
    const unknown = await get('/no-such-page');
    const admin = await get('/admin/orders');
    assert.equal(unknown.status, 404, `${who}: /no-such-page`);
    // The 404 page's canonical link names the requested path; all else must match word for word.
    const same = { ...admin, body: admin.body.replaceAll('/admin/orders', '/no-such-page') };
    assert.deepEqual(same, unknown, `${who}: /admin/orders differs from /no-such-page`);
    assert.doesNotMatch(admin.body, /FOTHY-CO-HIDDEN/, `${who}: an order leaked`);
  }
});

// Catches: the studio check comparing the email case-sensitively, or the empty
// list cached by a shared cache or showing nothing at all.
test('the studio email in another letter case sees "No orders yet", not cached, with no orders', async () => {
  const { sql, db } = memoryDb();
  const studio = await signIn(sql, STUDIO_EMAIL.toUpperCase());
  const page = await visitor(db, studio)('/admin/orders');
  assert.equal(page.status, 200);
  assert.equal(page.cache, 'no-store');
  assert.match(page.body, /No orders yet/);
});

// Catches: orders listed oldest first, a field label dropped, a blank field
// hidden, customer text rendered as HTML, an unreadable brief dropping its
// order (or failing the page) and submitted times shown in UTC.
test('the studio sees every order newest first, with every field, escaped, in Eastern time', async () => {
  const { sql, db } = memoryDb();
  const studio = await signIn(sql, STUDIO_EMAIL);
  addOrder(sql, 'FOTHY-CO-OLDEST', 1_767_225_600, { // 2026-01-01 00:00 UTC
    firstName: 'Olive', lastName: 'Old', email: 'olive@example.test', shape: 'Almond',
    dreamDesign: '<script>alert(1)</script> & roses', fingers: { ring: 'Gold foil' },
  });
  addOrder(sql, 'FOTHY-CO-UNREADABLE', 1_767_229_200, 'not json {');
  addOrder(sql, 'FOTHY-CO-NEWEST', 1_783_000_800, { firstName: 'Nia' }); // 2026-07-02 14:00 UTC
  const page = await visitor(db, studio)('/admin/orders');
  assert.equal(page.status, 200);

  const at = ['FOTHY-CO-NEWEST', 'FOTHY-CO-UNREADABLE', 'FOTHY-CO-OLDEST'].map((id) => page.body.indexOf(id));
  assert.ok(at.every((i) => i >= 0), `an order is missing: ${at}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'orders are not newest first');

  const oldest = page.body.slice(at[2]);
  for (const label of ['Name', 'Email', 'Phone', 'Shape', 'Length', 'Quantity', 'Deadline', 'Styles', 'Finishes',
    'Same on all fingers', 'Thumb', 'Index', 'Middle', 'Ring', 'Pinky', 'Dream design', 'Photos', 'Reference', 'Submitted']) {
    assert.match(oldest, new RegExp(`<dt>${label}</dt>`), `label ${label} missing`);
  }
  assert.match(oldest, /<dt>Phone<\/dt>\s*<dd><\/dd>/, 'a blank field is not shown empty');
  assert.match(oldest, /<dt>Ring<\/dt>\s*<dd>Gold foil<\/dd>/);
  assert.match(oldest, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; roses/);
  assert.doesNotMatch(page.body, /<script>alert\(1\)<\/script>/, 'customer text rendered as HTML');
  assert.match(oldest, /<dt>Submitted<\/dt>\s*<dd>Dec 31, 2025 7:00\s*PM EST<\/dd>/);
  assert.match(page.body.slice(at[0], at[1]), /<dt>Submitted<\/dt>\s*<dd>Jul 2, 2026 10:00\s*AM EDT<\/dd>/);
  assert.match(page.body.slice(at[1], at[2]), /<dt>Name<\/dt>\s*<dd><\/dd>/, 'the unreadable brief is not listed blank');
});

function addGift(sql: DatabaseSync, id: string, senderEmail: string, status: string) {
  sql.prepare(`INSERT INTO gift_purchases (id, square_order_id, gift_kind, sender_name, sender_email, recipient_name, recipient_email, amount_cents, payment_link_url, status, created_at)
    VALUES (?, ?, 'gift_set', 'Ana <b>', ?, 'Bea', 'bea@example.test', 4000, ?, ?, 1767225600)`) // 2026-01-01 00:00 UTC
    .run(id, `SQ-${id}`, senderEmail, `https://square.link/u/${id}`, status);
}

// Catches (#21 item 5): an unpaid gift missing from /admin/orders, listed without the buyer's
// email (the studio's only way to reach them) or pay link, a paid gift still listed as
// unpaid, or the gift list shown to anyone but the studio.
test('the studio sees each unpaid gift with the sender email and pay link, not paid ones', async () => {
  const { sql, db } = memoryDb();
  const studio = await signIn(sql, STUDIO_EMAIL);
  const customer = await signIn(sql, 'customer@example.test');
  addGift(sql, 'GIFT-UNPAID', 'buyer@example.test', 'link_created');
  addGift(sql, 'GIFT-PAID', 'paid-buyer@example.test', 'paid');
  const page = await visitor(db, studio)('/admin/orders');
  assert.equal(page.status, 200);
  const gifts = page.body.slice(page.body.indexOf('Unpaid gifts'));
  assert.match(gifts, /<dt>Sender email<\/dt>\s*<dd>buyer@example\.test<\/dd>/);
  assert.match(gifts, /<dt>Sender<\/dt>\s*<dd>Ana &lt;b&gt;<\/dd>/, 'sender text not escaped');
  assert.match(gifts, /<dt>Amount<\/dt>\s*<dd>\$40\.00<\/dd>/);
  assert.match(gifts, /<dt>Started<\/dt>\s*<dd>Dec 31, 2025 7:00\s*PM EST<\/dd>/);
  assert.match(gifts, /href="https:\/\/square\.link\/u\/GIFT-UNPAID"/);
  assert.doesNotMatch(page.body, /paid-buyer@example\.test|GIFT-PAID/, 'a paid gift is listed as unpaid');
  assert.doesNotMatch((await visitor(db, customer)('/admin/orders')).body, /buyer@example\.test/, 'a customer sees the gift list');
});
