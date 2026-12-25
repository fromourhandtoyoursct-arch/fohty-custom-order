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
const { cartKvKey } = await import('../src/lib/cart.ts');
const { sha256Base64Url } = await import('../src/lib/crypto.ts');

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

/** A bag that holds one V1 line, sent only when a caller passes its cookie. */
const FULL_CART = 'fullcart_noindex_0001';
/** A live magic link with no init cookie in the request, so /auth/magic/<it> shows the confirm page. */
const MAGIC = 'tok_noindex_confirm_0001';

/** GET each path over one in-memory D1, signed in, and return each page's status and HTML. */
async function pages(paths: string[], cookie = ''): Promise<{ path: string; status: number; html: string }[]> {
  const m = memoryDb();
  const { token } = await signIn(m.sql, 'ana@example.test');
  m.sql.prepare(`INSERT INTO magic_links (token_hash, init_nonce_hash, email, expires_at) VALUES (?, 'x', 'ana@example.test', ?)`)
    .run(await sha256Base64Url(MAGIC), Math.floor(Date.now() / 1000) + 600);
  const bag = { id: FULL_CART, version: 1, created_at: 0, updated_at: 0, items: [{ variation_id: 'V1', qty: 1, added_at: 0 }] };
  const env = {
    DB: m.db, SITE_ORIGIN: ORIGIN, SQUARE_LOCATION_ID: 'L1', EMAIL_FROM_NAME: 'From Our Hand To Yours',
    CACHE: memoryKv({ 'catalog:current': JSON.stringify(SNAP), [cartKvKey(FULL_CART)]: JSON.stringify(bag) }),
  };
  const out = [];
  for (const path of paths) {
    const headers = { cookie: `__Host-session=${token}${cookie}` };
    const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { headers }), env as never, ctx);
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

// Catches: noindex dropped from the bag-with-items page (bagPage), the magic-link confirm page or
// authErrorPage, which the empty /cart and the pages above never render.
test('bag with items, sign-in confirm and sign-in error pages carry the robots noindex meta tag', async () => {
  const want: Record<string, RegExp> = {
    '/cart': /<h1>Almost yours\.<\/h1>/,
    [`/auth/magic/${MAGIC}`]: /<h1>Confirm sign in<\/h1>/,
    '/auth/magic/bad': /<h1>We couldn't sign you in<\/h1>/,
  };
  for (const { path, status, html } of await pages(Object.keys(want), `; __Host-cart=${FULL_CART}`)) {
    assert.equal(status, 200, `GET ${path} status`);
    assert.match(html.replace(/&#39;/g, "'"), want[path], `GET ${path} is not the page under test`);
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
