// The studio's Ready to ship switch per set (#51 slice 1): GET /admin/sets and its POST (src/routes/admin.tsx,
// src/lib/ready-sets.ts), and the Ready to ship or Made to order label on the product card and page,
// through the whole Worker (src/index.ts): its CSRF and session middleware and its 404 page, over the
// in-memory D1 with the real migrations. Imports the loader hooks first, so it also runs alone with `node --test`.
import '../scripts/ts-hooks.mjs';
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { memoryDb, signIn } from './helpers/memory-db.ts';
import { memoryKv } from './helpers/memory-kv.ts';

const { default: worker } = await import('../src/index.ts');
const { STUDIO_EMAIL } = await import('../src/lib/admin.ts');

const ORIGIN = 'https://shop.example.test';
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

const set = (id: string, name: string, imageIds: string[] = []) => ({
  id, name, imageIds, categoryIds: [],
  variations: [{ id: `${id}-v`, itemId: id, name: 'Set', priceCents: 3500, currency: 'USD', ordinal: 0 }],
  isArchived: false, updatedAt: '2026-12-01T00:00:00Z', ecomVisible: true,
});
// Not in name order, so the studio page must sort; HIDDEN is on HIDDEN_ITEM_IDS, so the site does not show it.
const SNAP = {
  schemaVersion: 2, version: 1, categories: [], imageById: { IMG: { id: 'IMG', url: 'https://img.example.test/ruby.jpg' } },
  items: [set('RUBY', 'Ruby Almond', ['IMG']), set('HIDDEN', 'Hidden Coffin'), set('PEARL', 'Pearl & Gold Oval')],
};

let sql: DatabaseSync;
let env: Record<string, unknown>;
let studio: string;
let customer: string;

beforeEach(async () => {
  const m = memoryDb();
  sql = m.sql;
  // A fresh fetchedAt keeps getCatalog on the cached snapshot (no Square call).
  env = {
    DB: m.db, CACHE: memoryKv({ 'catalog:current': JSON.stringify({ ...SNAP, fetchedAt: Date.now() }) }), SITE_ORIGIN: ORIGIN,
    SQUARE_LOCATION_ID: 'L1', EMAIL_FROM_NAME: 'From Our Hand To Yours', HIDDEN_ITEM_IDS: 'HIDDEN',
  };
  studio = (await signIn(sql, STUDIO_EMAIL)).token;
  customer = (await signIn(sql, 'customer@example.test')).token;
});

const cookie = (session?: string) => `__Host-csrf=fixedcsrftoken${session ? `; __Host-session=${session}` : ''}`;

async function get(path: string, session?: string) {
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { headers: { cookie: cookie(session) } }), env as never, ctx);
  return { status: res.status, cache: res.headers.get('cache-control'), body: await res.text() };
}

/** The On or Off form as the page submits it; csrf is the _csrf field (the cookie holds fixedcsrftoken). */
async function toggle(id: string, ready: string, session?: string, o: { csrf?: string | null; q?: string } = {}) {
  const csrf = o.csrf === undefined ? 'fixedcsrftoken' : o.csrf;
  const body = new URLSearchParams({ ready, q: o.q ?? '', ...(csrf === null ? {} : { _csrf: csrf }) });
  const res = await worker.fetch(new Request(`${ORIGIN}/admin/sets/${id}`, {
    method: 'POST', body, headers: { cookie: cookie(session), 'content-type': 'application/x-www-form-urlencoded' },
  }), env as never, ctx);
  return { status: res.status, location: res.headers.get('location') };
}

const rows = () => sql.prepare(`SELECT item_id, ready FROM ready_sets ORDER BY item_id`).all().map((r) => ({ ...r }));
/** The one studio row on /admin/sets that holds set `id`. */
const studioRow = (body: string, id: string) => body.match(new RegExp(`<article class="adm-order adm-ig-post">(?:(?!</article>)[^])*?action="/admin/sets/${id}"[^]*?</article>`))?.[0] ?? '';
/** The one product card on a shop page that links to set `id`. */
const shopCard = (body: string, id: string) => body.match(new RegExp(`<article class="product-card"(?:(?!</article>)[^])*?href="/product/${id}"[^]*?</article>`))?.[0] ?? '';
const label = (card: string) => card.match(/<p class="product-card-ready">([^<]*)<\/p>/)?.[1];
const pdpLines = (body: string) => body.match(/<p class="pdp-ready">([^<]*)<\/p>\s*<p class="pdp-ready-timing">([^<]*)<\/p>/)?.slice(1);
const jsonLd = (body: string) => body.match(/<script type="application\/ld\+json">[^]*?<\/script>/)?.[0];

// Catches: /admin/sets or its POST shown or obeyed for a signed-out visitor or a customer (a login
// redirect, a 403 or any page that differs from the plain 404 hints the page exists), and an On
// from them saving a row anyway.
test('/admin/sets and its POST are the plain 404 for a signed-out visitor and a customer', async () => {
  for (const [who, session] of [['signed out', undefined], ['customer', customer]] as const) {
    const unknown = await get('/no-such-page', session);
    const page = await get('/admin/sets', session);
    assert.equal(unknown.status, 404, `${who}: /no-such-page`);
    assert.deepEqual({ ...page, body: page.body.replaceAll('/admin/sets', '/no-such-page') }, unknown, `${who}: GET /admin/sets differs from /no-such-page`);
    assert.equal((await toggle('RUBY', '1', session)).status, 404, `${who}: POST /admin/sets/RUBY ready=1`);
  }
  assert.deepEqual(rows(), [], 'a refused POST saved a row');
});

// Catches: sets out of name order, a set the site hides listed, a row missing its photo, name or
// button, a wrong ready count, a search that does not filter by name or forgets its text, a form
// with no _csrf, a cached page, /admin/orders not linking here, and a POST saved without CSRF,
// with a value other than 0 or 1, or for a set the site does not show.
test('the studio page lists the shown sets in name order with photo, button, search and ready count', async () => {
  const page = await get('/admin/sets', studio);
  assert.equal(page.status, 200);
  assert.equal(page.cache, 'no-store');
  assert.ok(page.body.indexOf('/admin/sets/PEARL') < page.body.indexOf('/admin/sets/RUBY'), 'not in name order');
  assert.ok(!page.body.includes('Hidden Coffin'), 'a set on HIDDEN_ITEM_IDS is listed');
  assert.match(page.body, /0 of 2 sets ready to ship/);
  assert.match(studioRow(page.body, 'RUBY'), /<img src="https:\/\/img\.example\.test\/ruby\.jpg"/, 'RUBY photo');
  assert.match(studioRow(page.body, 'PEARL'), /<span class="adm-ig-nopic">No picture<\/span>/, 'PEARL no photo');
  assert.match(studioRow(page.body, 'PEARL'), /<p class="adm-ig-caption">Pearl &amp; Gold Oval<\/p>/, 'PEARL name escaped');
  assert.match(studioRow(page.body, 'RUBY'), /<input type="hidden" name="_csrf" value="fixedcsrftoken">\s*<input type="hidden" name="ready" value="1">[^]*Ready to ship: Off<\/button>/, 'RUBY Off form');
  assert.match(page.body, /<form class="adm-filter" method="get" action="\/admin\/sets">/, 'search box');
  assert.match((await get('/admin/orders', studio)).body, /href="\/admin\/sets">Ready sets</, '/admin/orders link');

  assert.equal((await toggle('RUBY', '1', studio, { csrf: null })).status, 403, 'POST with no _csrf');
  assert.equal((await toggle('RUBY', '1', studio, { csrf: 'wrongtoken' })).status, 403, 'POST with a wrong _csrf');
  assert.equal((await toggle('RUBY', 'yes', studio)).status, 404, 'POST ready=yes');
  assert.equal((await toggle('HIDDEN', '1', studio)).status, 404, 'POST for a hidden set');
  assert.equal((await toggle('NOPE', '1', studio)).status, 404, 'POST for no such set');
  assert.deepEqual(rows(), [], 'a refused POST saved a row');

  assert.deepEqual(await toggle('RUBY', '1', studio, { q: 'ruby' }), { status: 303, location: '/admin/sets?q=ruby' });
  const found = await get('/admin/sets?q=RUB', studio);
  assert.match(found.body, /1 of 2 sets ready to ship/, 'count after On');
  assert.ok(found.body.includes('/admin/sets/RUBY') && !found.body.includes('/admin/sets/PEARL'), 'search by name');
  assert.match(found.body, /name="q" value="RUB"/, 'search text kept');
  assert.match(studioRow(found.body, 'RUBY'), /name="ready" value="0">[^]*Ready to ship: On<\/button>/, 'RUBY On form');
});

// Catches: a set with no row not reading as Made to order, the switch not reaching the shop card or
// product page (or the page's timing line), Off not bringing Made to order back, and the
// product structured data changing with the switch.
test('with no rows every set is Made to order; On shows Ready to ship on card and page, Off brings it back', async () => {
  const before = { shop: (await get('/catalog')).body, page: (await get('/product/RUBY')).body };
  assert.equal(label(shopCard(before.shop, 'RUBY')), 'Made to order', 'RUBY card');
  assert.equal(label(shopCard(before.shop, 'PEARL')), 'Made to order', 'PEARL card');
  assert.deepEqual(pdpLines(before.page), ['Made to order', 'Made by hand for you. Ships in 3 to 5 business days.']);

  assert.equal((await toggle('RUBY', '1', studio)).status, 303);
  const on = { shop: (await get('/catalog')).body, page: (await get('/product/RUBY')).body };
  assert.equal(label(shopCard(on.shop, 'RUBY')), 'Ready to ship', 'RUBY card after On');
  assert.equal(label(shopCard(on.shop, 'PEARL')), 'Made to order', 'PEARL card after RUBY On');
  assert.deepEqual(pdpLines(on.page), ['Ready to ship', 'Ships in 2 to 3 business days.']);
  assert.ok(jsonLd(before.page), 'no structured data');
  assert.equal(jsonLd(on.page), jsonLd(before.page), 'structured data changed with the switch');

  assert.equal((await toggle('RUBY', '0', studio)).status, 303);
  assert.equal(label(shopCard((await get('/catalog')).body, 'RUBY')), 'Made to order', 'RUBY card after Off');
  assert.deepEqual(pdpLines((await get('/product/RUBY')).body), ['Made to order', 'Made by hand for you. Ships in 3 to 5 business days.']);
});
