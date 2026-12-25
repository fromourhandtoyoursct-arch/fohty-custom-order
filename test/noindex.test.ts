// Issue #39 slice 2: Layout's `noindex` prop (src/views/layout.tsx). Utility pages (sign-in, bag,
// search, account) carry <meta name="robots" content="noindex">; the pages a shopper finds from a
// search engine do not; robots.txt does not block /login or /search, else no crawler reads the tag.
// Runs through the Worker over the in-memory D1 and a stub catalog cache.
// Imports the loader hooks first, so it also runs alone with `node --test`.
import '../scripts/ts-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { memoryDb, signIn } from './helpers/memory-db.ts';
import { memoryKv } from './helpers/memory-kv.ts';

const { default: worker } = await import('../src/index.ts');

const ORIGIN = 'https://shop.example.test';
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const NOINDEX = '<meta name="robots" content="noindex">';
/** One set, so /product/I1 renders; a fresh snapshot keeps getCatalog off Square. */
const SNAP = {
  schemaVersion: 2, version: 1, fetchedAt: Date.now(), categories: [], imageById: {},
  items: [{
    id: 'I1', name: 'Ruby Set', imageIds: [], categoryIds: [], isArchived: false, updatedAt: '', ecomVisible: true,
    variations: [{ id: 'V1', itemId: 'I1', name: 'Medium', priceCents: 2999, currency: 'USD', ordinal: 0 }],
  }],
};

/** GET each path over one in-memory D1, signed in, and return each page's status and HTML. */
async function pages(paths: string[]): Promise<{ path: string; status: number; html: string }[]> {
  const m = memoryDb();
  const { token } = await signIn(m.sql, 'ana@example.test');
  const env = {
    DB: m.db, CACHE: memoryKv({ 'catalog:current': JSON.stringify(SNAP) }), SITE_ORIGIN: ORIGIN,
    SQUARE_LOCATION_ID: 'L1', EMAIL_FROM_NAME: 'From Our Hand To Yours',
  };
  const out = [];
  for (const path of paths) {
    const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { headers: { cookie: `__Host-session=${token}` } }), env as never, ctx);
    out.push({ path, status: res.status, html: await res.text() });
  }
  return out;
}

// Catches: a utility page left off the noindex prop, so search engines list sign-in, bag, search or account pages.
test('utility and account pages carry the robots noindex meta tag', async () => {
  const paths = [
    '/login', '/cart', '/search', '/search?q=ruby',
    '/account', '/account/orders', '/account/orders/missing', '/account/subscriptions',
    '/account/addresses', '/account/settings', '/account/custom-orders',
  ];
  for (const { path, status, html } of await pages(paths)) {
    assert.equal(status, path === '/account/orders/missing' ? 404 : 200, `GET ${path} status`);
    assert.ok(html.includes(NOINDEX), `GET ${path} has no robots noindex meta tag`);
  }
});

// Catches: noindex leaking onto the pages that should be found, such as a Layout default of true.
test('home, catalog, about and a product page carry no robots noindex meta tag', async () => {
  for (const { path, status, html } of await pages(['/', '/catalog', '/about', '/product/I1'])) {
    assert.equal(status, 200, `GET ${path} status`);
    assert.doesNotMatch(html, /<meta name="robots"[^>]*noindex/, `GET ${path} has a robots noindex meta tag`);
  }
});

// Catches: a robots.txt Disallow that covers /login or /search, which stops crawlers reading the noindex tag.
test('robots.txt does not block /login or /search', () => {
  const rules = readFileSync(new URL('../public/robots.txt', import.meta.url), 'utf8')
    .split('\n').map((l) => l.trim()).filter((l) => /^disallow:/i.test(l)).map((l) => l.slice('disallow:'.length).trim());
  for (const path of ['/login', '/search']) {
    const block = rules.find((r) => r !== '' && path.startsWith(r));
    assert.equal(block, undefined, `robots.txt Disallow: ${block} blocks ${path}`);
  }
});
