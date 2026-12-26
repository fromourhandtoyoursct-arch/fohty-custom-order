// The homepage "Follow along on Instagram" section and its Show more route (#33,
// src/routes/home.tsx, src/views/components/instagram-feed.tsx, src/lib/instagram.ts
// visiblePosts) and public/js/instagram.js, the six choices above it (#38, #44) and /catalog keeping the sets.
// Runs through the Worker over the in-memory D1.
// Imports the loader hooks first, so it also runs alone with `node --test`.
import '../scripts/ts-hooks.mjs';
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import type { DatabaseSync } from 'node:sqlite';
import { memoryDb } from './helpers/memory-db.ts';
import { memoryKv } from './helpers/memory-kv.ts';

const { default: worker } = await import('../src/index.ts');

const ORIGIN = 'https://shop.example.test';
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

let sql: DatabaseSync;
let env: Record<string, unknown>;

beforeEach(() => {
  const m = memoryDb();
  sql = m.sql;
  // A fresh catalog snapshot keeps getCatalog off Square.
  const snap = { schemaVersion: 2, version: 1, fetchedAt: Date.now(), items: [], categories: [], imageById: {} };
  env = {
    DB: m.db, CACHE: memoryKv({ 'catalog:current': JSON.stringify(snap) }), SITE_ORIGIN: ORIGIN,
    SQUARE_LOCATION_ID: 'L1', EMAIL_FROM_NAME: 'From Our Hand To Yours', INSTAGRAM_TOKEN: 'IGTOKEN',
  };
});

/** Posted on day `day` of November 2026 (past 30 rolls into December), 17:00 UTC. */
function add(id: string, day: number, o: { type?: string; image?: string | null; link?: string | null; auto?: 0 | 1; choice?: 'hide' | 'show' | null } = {}) {
  sql.prepare(`INSERT INTO instagram_posts (id, permalink, media_type, image_url, caption, posted_at, auto_hidden, choice, synced_at)
    VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 0)`).run(
    id,
    o.link === undefined ? `https://www.instagram.com/p/${id}/` : o.link,
    o.type ?? 'IMAGE',
    o.image === undefined ? `https://scontent.cdninstagram.com/${id}.jpg` : o.image,
    Date.UTC(2026, 10, day, 17) / 1000,
    o.auto ?? 0,
    o.choice ?? null,
  );
}

const HIDDEN = ['HIDE', 'AUTO', 'NOPIC', 'NOLINK'];
/** 30 visible posts (v01..v29, a reel at v29, and SHOWN: an event the studio chose to show) and 4 left out, all newer. */
function addFeed() {
  for (let d = 1; d <= 29; d++) add(`v${String(d).padStart(2, '0')}`, d, d === 29 ? { type: 'VIDEO' } : {});
  add('SHOWN', 30, { auto: 1, choice: 'show' });
  add('HIDE', 40, { choice: 'hide' });
  add('AUTO', 41, { auto: 1 });
  add('NOPIC', 42, { image: null, type: 'VIDEO' });
  add('NOLINK', 43, { link: null });
}
/** Every visible id, newest first. */
const ALL = ['SHOWN', ...Array.from({ length: 29 }, (_, i) => `v${String(29 - i).padStart(2, '0')}`)];

async function get(path: string): Promise<Response> {
  return worker.fetch(new Request(`${ORIGIN}${path}`), env as never, ctx);
}
async function page(path: string): Promise<string> {
  const res = await get(path);
  assert.equal(res.status, 200, `GET ${path}`);
  return res.text();
}
const tileIds = (body: string) => [...body.matchAll(/<a class="ig-tile" href="https:\/\/www\.instagram\.com\/p\/([^/]+)\/"/g)].map((m) => m[1]);
/** The Show more href as a browser reads it (the page escapes its & as &amp;). */
const moreHref = (body: string) => body.match(/<a class="btn btn-secondary" href="([^"]+)" data-ig-more>Show more<\/a>/)?.[1].replaceAll('&amp;', '&') ?? null;
/** The Show more page that starts after post `id`. */
function cursorUrl(id: string): string {
  const row = sql.prepare(`SELECT posted_at FROM instagram_posts WHERE id = ?`).get(id) as { posted_at: number };
  return `/instagram?t=${row.posted_at}&id=${id}`;
}

// Catches: the section missing or out of place, more or fewer than the 12 newest, a hidden,
// auto-hidden, picture-less or link-less post shown, a 'show' choice not beating auto_hidden,
// a Show more that is not the secondary button linking to the next page, and an Instagram embed.
test('homepage shows the 12 newest visible tiles under the choices, with Show more to the next page', async () => {
  addFeed();
  const body = await page('/');
  const at = body.indexOf('<section class="ig-section"');
  assert.ok(at > body.indexOf('<div class="home-choices">') && at < body.indexOf('<footer'), 'section between the choices and the footer');
  assert.match(body, /<h2 class="ig-title">Follow along on Instagram<\/h2>/);
  assert.match(body, /<a class="ig-handle" href="https:\/\/www\.instagram\.com\/fromourhandtoyours" target="_blank" rel="noopener">@fromourhandtoyours<\/a>/);
  assert.deepEqual(tileIds(body), ALL.slice(0, 12));
  for (const id of HIDDEN) assert.ok(!body.includes(`/${id}`), `${id} on the homepage`);
  assert.equal(moreHref(body), cursorUrl('v19'));
  assert.doesNotMatch(body, /<iframe|instagram-media|<script[^>]+src="https?:\/\//, 'an Instagram script or embed');
});

// Catches: a reel without its cover, play mark or accessible name, a tile not opening its
// permalink in a new tab with rel noopener, and a picture that does not load lazily.
test('a reel tile shows its cover with a white play mark and links to its permalink', async () => {
  addFeed();
  const body = await page('/');
  const tile = body.match(/<a class="ig-tile" href="https:\/\/www\.instagram\.com\/p\/v29\/"[^]*?<\/a>/)?.[0] ?? '';
  assert.match(tile, /target="_blank" rel="noopener" aria-label="Instagram reel, November 29, 2026"/);
  assert.match(tile, /<img src="https:\/\/scontent\.cdninstagram\.com\/v29\.jpg" alt="" loading="lazy"/);
  assert.match(tile, /<svg class="ig-play"[^]*fill="#ffffff"/);
  const photo = body.match(/<a class="ig-tile" href="https:\/\/www\.instagram\.com\/p\/v28\/"[^]*?<\/a>/)?.[0] ?? '';
  assert.match(photo, /aria-label="Instagram post, November 28, 2026"/);
  assert.doesNotMatch(photo, /ig-play/);
});

// Catches: a Show more page that repeats or skips posts, lists a hidden one, or keeps its button on
// the last page, and a Show more page answered with no token or a cursor not of feedPageUrl's shape.
test('the Show more route pages through only visible posts until none are left', async () => {
  addFeed();
  const second = await page(cursorUrl('v19'));
  assert.deepEqual(tileIds(second), ALL.slice(12, 24));
  assert.equal(moreHref(second), cursorUrl('v07'));
  const last = await page(cursorUrl('v07'));
  assert.deepEqual(tileIds(last), ALL.slice(24));
  assert.equal(moreHref(last), null, 'Show more on the last page');
  for (const id of HIDDEN) assert.ok(!(second + last).includes(`/${id}`), `${id} on a Show more page`);
  for (const q of ['?t=abc&id=v19', '?t=1&id=a%20b', '?t=1', '?id=v19', '']) {
    assert.equal((await get(`/instagram${q}`)).status, 404, `/instagram${q}`);
  }
  delete env.INSTAGRAM_TOKEN;
  assert.equal((await get(cursorUrl('v19'))).status, 404, 'Show more page with no token');
});

/**
 * Runs the real public/js/instagram.js over a stub DOM holding the homepage's grid and Show more
 * link; the stub reads each route answer with the same patterns as tileIds and moreHref above.
 */
function showMore(home: string) {
  const grid: string[] = tileIds(home);
  let href = moreHref(home) as string;
  const state = { grid, removed: false, location: '' };
  let onClick: ((e: { preventDefault(): void }) => Promise<void>) | null = null;
  const link = {
    get href() { return `${ORIGIN}${href}`; },
    getAttribute: () => href,
    setAttribute: (name: string, v: string) => { assert.equal(name, 'href'); href = v; },
    addEventListener: (type: string, fn: typeof onClick) => { assert.equal(type, 'click'); onClick = fn; },
    parentNode: { remove: () => { state.removed = true; } },
  };
  const document = {
    querySelector: (s: string) => ({ '[data-ig-more]': link, '[data-ig-grid]': { append: (...ids: string[]) => grid.push(...ids) } })[s] ?? null,
  };
  class DOMParser {
    parseFromString(text: string) {
      return {
        querySelectorAll: (s: string) => { assert.equal(s, '[data-ig-grid] > .ig-tile'); return tileIds(text); },
        querySelector: (s: string) => { assert.equal(s, '[data-ig-more]'); const h = moreHref(text); return h && { getAttribute: () => h }; },
      };
    }
  }
  const fetch = (url: string, init: RequestInit) => worker.fetch(new Request(url, init), env as never, ctx);
  const window = { location: { get href() { return state.location; }, set href(v: string) { state.location = v; } } };
  runInNewContext(readFileSync(new URL('../public/js/instagram.js', import.meta.url), 'utf8'), { document, DOMParser, fetch, window });
  assert.ok(onClick, 'no click handler on Show more');
  // The handler returns its fetch chain, so each click is awaited to its end.
  return { state, click: () => onClick!({ preventDefault() {} }) };
}

// Catches: public/js/instagram.js not adding the next page's tiles in order, adding a second copy,
// or leaving Show more up once none are left.
test('instagram.js Show more adds the next 12 from the route until the button goes away', async () => {
  addFeed();
  const { state, click } = showMore(await page('/'));
  for (let i = 0; i < 3 && !state.removed; i++) await click();
  assert.equal(state.location, '', 'a Show more read failed and fell back to the link');
  assert.ok(state.removed, 'Show more still up after the last page');
  assert.deepEqual(state.grid, ALL);
});

// Catches review E1: Show more paged by row offset, so a post the hourly sync adds after the
// homepage loaded pushed the 12th tile onto the next page and the visitor saw it twice.
test('a post synced in after the homepage loads does not repeat a tile on Show more', async () => {
  addFeed();
  const { state, click } = showMore(await page('/'));
  add('NEW', 50);
  for (let i = 0; i < 3 && !state.removed; i++) await click();
  assert.equal(state.location, '', 'a Show more read failed and fell back to the link');
  assert.deepEqual(state.grid, ALL);
});

// Catches review E1: with 13 visible posts, hiding the 13th after the homepage loaded made the
// offset page 404, and the script sent the visitor to "Page not found".
test('a post hidden after the homepage loads leaves Show more with nothing to add, and it goes away', async () => {
  for (let d = 1; d <= 13; d++) add(`v${String(d).padStart(2, '0')}`, d);
  const home = await page('/');
  const { state, click } = showMore(home);
  sql.prepare(`UPDATE instagram_posts SET choice = 'hide' WHERE id = 'v01'`).run();
  await click();
  assert.equal(state.location, '', 'sent away from the homepage');
  assert.ok(state.removed, 'Show more still up');
  assert.deepEqual(state.grid, tileIds(home));
});

// Catches: the section, or an empty one, shown when the Worker has no Instagram token.
test('with no token the homepage answers 200 without the section', async () => {
  addFeed();
  delete env.INSTAGRAM_TOKEN;
  assert.doesNotMatch(await page('/'), /ig-section|Follow along on Instagram/);
});

// Catches: an empty section shown when every saved post is hidden or has no picture.
test('with no visible posts the homepage answers 200 without the section', async () => {
  add('HIDE', 40, { choice: 'hide' });
  add('AUTO', 41, { auto: 1 });
  add('NOPIC', 42, { image: null });
  assert.doesNotMatch(await page('/'), /ig-section|Follow along on Instagram/);
});

// Catches: a database error on the Instagram read breaking the homepage, or going unlogged.
test('with a database error the homepage answers 200 without the section and logs it', async (t) => {
  env.DB = { prepare() { throw new Error('D1_ERROR: no such table: instagram_posts'); } };
  const errors: string[] = [];
  t.mock.method(console, 'error', (...a: unknown[]) => { errors.push(a.map(String).join(' ')); });
  assert.doesNotMatch(await page('/'), /ig-section|Follow along on Instagram/);
  assert.deepEqual(errors, ['home.instagram.failed D1_ERROR: no such table: instagram_posts']);
});

/** A catalog snapshot of `n` single-variation sets, each with one photo. */
function setsSnapshot(n: number) {
  const items = Array.from({ length: n }, (_, i) => ({
    id: `S${i}`, name: `Set ${i}`, imageIds: [`I${i}`], categoryIds: [],
    variations: [{ id: `S${i}-v`, itemId: `S${i}`, name: 'Set', priceCents: 3500, currency: 'USD', ordinal: 0 }],
    isArchived: false, updatedAt: '2026-12-01T00:00:00Z', ecomVisible: true,
  }));
  const imageById = Object.fromEntries(items.map((_, i) => [`I${i}`, { id: `I${i}`, url: `https://img.test/I${i}.jpg` }]));
  return { schemaVersion: 2, version: 1, fetchedAt: Date.now(), items, categories: [], imageById };
}
const BOOKING = 'https://calendly.com/example/15min';
/** Each homepage choice link as [class, href, extra attributes, title, small line], in page order. */
function choices(body: string): string[][] {
  const group = body.match(/<div class="home-choices">([\s\S]*?)\n\s*<\/div>\s*<\/div>\s*<\/section>/)?.[1] ?? '';
  return [...group.matchAll(/<a class="([^"]+)" href="([^"]+)"([^>]*)>\s*<span><b>([^<]+)<\/b><small>([^<]+)<\/small><\/span>\s*<span class="home-choice-arrow" aria-hidden="true">→<\/span>\s*<\/a>/g)]
    .map((m) => m.slice(1));
}
const FIVE = [
  ['home-choice home-choice-primary', '/catalog', '', 'Fresh from our hand', 'Shop all our sets'],
  ['home-choice', '/custom-order', '', 'Create your own set for any occasion', 'Design it with us'],
  ['home-choice', '/subscriptions', '', 'Made For You, Monthly', 'A new set in your mailbox, every month'],
  ['home-choice', '/petite-nails', '', 'Petite Nails', 'Sized for teens'],
  ['home-choice', '/kids-nails', '', 'Kids Nails', 'Sized for pre-teens'],
];

// Catches (#38, #44): a choice missing, out of order (Petite and Kids not between Monthly and the
// consultation), with other text or address, the booking link not in a new tab with noopener, the sets,
// their end card or #37's See all sets left on the homepage, or the homepage still reading the catalog.
test('homepage has the six choices in order, no sets, and reads no catalog', async () => {
  addFeed();
  const kv = memoryKv({ 'catalog:current': JSON.stringify(setsSnapshot(9)) });
  const reads: string[] = [];
  env.CACHE = { ...kv, get: (k: string, o?: { type?: string }) => { reads.push(k); return kv.get(k, o); } };
  env.CONSULTATION_URL = BOOKING;
  const body = await page('/');
  assert.deepEqual(choices(body), [...FIVE,
    ['home-choice', BOOKING, ' target="_blank" rel="noopener"', 'Get a free consultation', '15 minutes by video']]);
  assert.ok(body.indexOf('<div class="home-choices">') < body.indexOf('<section class="ig-section"'), 'Instagram after the choices');
  assert.doesNotMatch(body, /product-card|See all sets|More being made by hand soon\.|Our shop is being prepared|Market Street|—/);
  assert.deepEqual(reads.filter((k) => k.startsWith('catalog:')), [], 'GET / read the catalog');
});

// Catches (#38, #44): the consultation choice shown, or left empty, with no booking address set.
test('with no consultation address the homepage has the first five choices only', async () => {
  assert.deepEqual(choices(await page('/')), FIVE);
});

// Catches (#38): taking the sets off the homepage also taking them, or their end card, off /catalog.
test('/catalog still lists every set and its end-of-grid card', async () => {
  env.CACHE = memoryKv({ 'catalog:current': JSON.stringify(setsSnapshot(9)) });
  const body = await page('/catalog');
  assert.equal(body.match(/<article class="product-card"/g)?.length, 9, 'all 9 sets');
  assert.match(body, /<div class="shop-soon-card">\s*<span>More being made by hand soon\.<\/span>\s*<\/div>\s*<\/div>/);
});
