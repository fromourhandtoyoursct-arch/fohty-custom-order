// Issue #9 (slice 3): the brand rules allow no em dash in text customers read, and a
// value not known yet shows nothing or "$0.00", never a dash. Before the fix the bag
// drawer showed "—" for subtotal and shipping until the bag loaded, the sign-in email
// signed off "— <name>", and a custom order with no shape or length was listed on
// /account/custom-orders as "— · —"; product and search pages printed one too. The
// account, product, search and auth routes use extensionless imports Node cannot load, so
// they are bundled once with esbuild (as test/cart-shipping.test.ts does), behind a
// stub that signs the user in, over the in-memory D1 and a stub catalog cache.
import '../scripts/ts-hooks.mjs';
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { memoryDb, addUser } from './helpers/memory-db.ts';

const { Layout } = await import('../src/views/layout.tsx');
const { magicLinkEmail } = await import('../src/lib/email.ts');
const { giftCardEmailHtml } = await import('../src/lib/giftcards.ts');
const { sha256Base64Url } = await import('../src/lib/crypto.ts');

const ENV = { EMAIL_FROM_NAME: 'From Our Hand To Yours', SITE_ORIGIN: 'https://example.test' };

type App = { request: (path: string, init: RequestInit, env: object, ctx: object) => Promise<Response> };
let app: App;
const CTX = { waitUntil() {}, passThroughOnException() {} };
/** One set with two sizes and no description, in the shape readCache accepts. */
const CATALOG = {
  schemaVersion: 2, version: 1, fetchedAt: Date.now(), categories: [], imageById: {},
  items: [{
    id: 'I1', name: 'Ruby Set', imageIds: [], categoryIds: [], isArchived: false, updatedAt: '', ecomVisible: true,
    variations: [
      { id: 'V1', itemId: 'I1', name: 'Medium', priceCents: 2999, currency: 'USD', ordinal: 0 },
      { id: 'V2', itemId: 'I1', name: 'Long', priceCents: 3499, currency: 'USD', ordinal: 1 },
    ],
  }],
};
// The shop pages read the Ready to ship switches (ready_sets) from D1.
const CATALOG_ENV = { ...ENV, DB: memoryDb().db, CACHE: { get: async (k: string) => (k === 'catalog:current' ? CATALOG : null), put: async () => {} } };

before(async () => {
  const out = await build({
    stdin: {
      contents: `import { Hono } from 'hono';
        import account from './src/routes/account.tsx';
        import product from './src/routes/product.tsx';
        import search from './src/routes/search.tsx';
        import auth from './src/routes/auth.tsx';
        const app = new Hono();
        app.use('*', async (c, next) => { c.set('user_id', 1); await next(); });
        app.route('/account', account);
        app.route('/product', product);
        app.route('/search', search);
        app.route('/', auth);
        export default app;`,
      resolveDir: process.cwd(), loader: 'ts',
    },
    bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent',
  });
  app = (await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`)).default as App;
});

// Catches: the bag drawer's subtotal and shipping printing a dash before the bag loads.
test('every page: bag drawer shows $0.00 subtotal and blank shipping before the bag loads, no em dash', async () => {
  const c = { env: ENV, req: { path: '/catalog' }, get: () => undefined };
  const page = String(await Layout({ c: c as never, title: 'Shop', children: '' }));
  assert.match(page, /<span data-drawer-subtotal>\$0\.00<\/span>/, 'GET /catalog drawer subtotal');
  assert.match(page, /<span data-drawer-shipping><\/span>/, 'GET /catalog drawer shipping');
  assert.ok(!page.includes('—'), 'GET /catalog layout has an em dash');
});

// Catches: the sign-in email's plain-text sign-off "— From Our Hand To Yours".
test('sign-in email has no em dash in subject, html or text', () => {
  const mail = magicLinkEmail(ENV as never, 'https://example.test/auth/magic?token=t1');
  for (const [part, s] of Object.entries(mail)) assert.ok(!s.includes('—'), `magic link ${part}: ${s}`);
  assert.match(mail.text, /\n\nFrom Our Hand To Yours$/);
});

// Catches: a custom order brief with no shape or length listed as "— · —".
test('account custom orders: a brief with missing parts lists only the parts it has, no dash', async () => {
  const { sql, db } = memoryDb();
  addUser(sql, 'ana@example.test');
  const briefs = [['co1', { length: 'Short' }], ['co2', { shape: 'Almond', length: 'Long', styles: ['French', 'Chrome', 'Ombre'] }], ['co3', {}]];
  for (const [i, [id, brief]] of briefs.entries()) {
    sql.prepare(`INSERT INTO custom_orders (id, user_id, email, brief_json, created_at) VALUES (?, 1, 'ana@example.test', ?, ?)`)
      .run(id as string, JSON.stringify(brief), 1000 - i);
  }
  const res = await app.request('/account/custom-orders', { headers: { Accept: 'text/html' } }, { ...ENV, DB: db }, CTX);
  assert.equal(res.status, 200, 'GET /account/custom-orders');
  const page = await res.text();
  const names = [...page.matchAll(/<span class="acct-activity-name">([^<]*)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(names, ['Short', 'Almond · Long · French, Chrome', ''], 'GET /account/custom-orders labels');
  assert.ok(!page.includes('—'), 'GET /account/custom-orders has an em dash');
});

// Catches: the product page's meta description fallback and size options printing an em dash.
test('product page with two sizes and no description has no em dash', async () => {
  const res = await app.request('/product/I1', { headers: { Accept: 'text/html' } }, CATALOG_ENV, CTX);
  assert.equal(res.status, 200, 'GET /product/I1');
  const page = await res.text();
  assert.match(page, /<meta name="description" content="Ruby Set: From Our Hand To Yours">/, 'GET /product/I1 description');
  assert.match(page, /<option value="V2">Long: \$34\.99<\/option>/, 'GET /product/I1 size option');
  assert.ok(!page.includes('—'), 'GET /product/I1 has an em dash');
});

// Catches: the no-results hint printing an em dash.
test('search with no results has no em dash', async () => {
  const res = await app.request('/search?q=zzz', { headers: { Accept: 'text/html' } }, CATALOG_ENV, CTX);
  const page = await res.text();
  assert.match(page, /palette, or occasion, or <a href="\/catalog">/, 'GET /search?q=zzz hint');
  assert.ok(!page.includes('—'), 'GET /search?q=zzz has an em dash');
});

// Catches: the sign-in confirm page's "close this page. Nothing will happen." hint
// (opened in another browser, so no init cookie) getting its em dash back.
test('sign-in confirm page has no em dash', async () => {
  const { sql, db } = memoryDb();
  const token = 'tok_confirm_page_0001';
  sql.prepare(`INSERT INTO magic_links (token_hash, init_nonce_hash, email, expires_at) VALUES (?, 'x', 'ana@example.test', ?)`)
    .run(await sha256Base64Url(token), Math.floor(Date.now() / 1000) + 600);
  const res = await app.request(`/auth/magic/${token}`, { headers: { Accept: 'text/html' } }, { ...ENV, DB: db }, CTX);
  assert.equal(res.status, 200, `GET /auth/magic/${token}`);
  const page = await res.text();
  assert.match(page, /<h1>Confirm sign in<\/h1>/, `GET /auth/magic/${token} is the confirm page`);
  assert.match(page, /If you didn't request this, close this page\. Nothing will happen\./, `GET /auth/magic/${token} hint`);
  assert.ok(!page.includes('—'), `GET /auth/magic/${token} has an em dash`);
});

const ORDER_LINE = 'With an account you can see your order and its status.';
async function loginPage(query: string): Promise<string> {
  const res = await app.request(`/login${query}`, { headers: { Accept: 'text/html' } }, ENV, CTX);
  assert.equal(res.status, 200, `GET /login${query}`);
  return res.text();
}

// Catches (#32 D6): /login saying only "Sign in", so a first-time customer does not see it also creates the account.
test('GET /login: heading and line say the link also creates an account, no em dash', async () => {
  const page = await loginPage('');
  assert.match(page, /<h1>Sign in or create an account<\/h1>/, 'GET /login heading');
  assert.ok(page.includes(`<p>We'll email you a link. No password needed. New here? The same link creates your account.</p>`), 'GET /login line');
  assert.ok(!page.includes(ORDER_LINE), 'GET /login with no return_to shows the order line');
  assert.ok(!page.includes('—'), 'GET /login has an em dash');
});

// Catches (#32 D6): the order line missing on the two order pages' sign-in, or shown for other or unsafe return_to values.
test('GET /login: the order line shows only for a safe return_to on /custom-order or /style-quiz', async () => {
  for (const to of ['/custom-order', '/style-quiz']) {
    assert.ok((await loginPage(`?return_to=${encodeURIComponent(to)}`)).includes(`<p>${ORDER_LINE}</p>`), `GET /login?return_to=${to} lacks the order line`);
  }
  // The last two start with /custom-order, so only safeReturnTo (not the startsWith check) refuses them.
  for (const to of ['/account', '/checkout', '//evil.test/custom-order', 'custom-order', '/custom-order\\evil', '/custom-order x']) {
    assert.ok(!(await loginPage(`?return_to=${encodeURIComponent(to)}`)).includes(ORDER_LINE), `GET /login?return_to=${to} shows the order line`);
  }
});

// Catches: the note under the primary address on /account/addresses getting its em dash back.
test('addresses page with a primary address has no em dash', async () => {
  const { sql, db } = memoryDb();
  addUser(sql, 'ana@example.test');
  sql.prepare(`UPDATE users SET square_customer_id = 'C1' WHERE id = 1`).run();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => Response.json(String(url).includes('/v2/customers/C1')
    ? { customer: { id: 'C1', given_name: 'Ana', family_name: 'Lee', address: { address_line_1: '1 Main St', locality: 'Austin', administrative_district_level_1: 'TX', postal_code: '78701' } } }
    : { orders: [] })) as typeof fetch;
  try {
    const env = { ...ENV, DB: db, SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't' };
    const res = await app.request('/account/addresses', { headers: { Accept: 'text/html' } }, env, CTX);
    assert.equal(res.status, 200, 'GET /account/addresses');
    const page = await res.text();
    assert.match(page, /To update your primary address, contact us\. Addresses are tied to your Square profile\./, 'GET /account/addresses note');
    assert.ok(!page.includes('—'), 'GET /account/addresses has an em dash');
  } finally {
    globalThis.fetch = realFetch;
  }
});

// Catches: the gift card email's "Keep this email safe." line getting its em dash back.
test('gift card email has no em dash', () => {
  const mail = giftCardEmailHtml({ recipientName: 'Friend', senderName: 'Sam', giftMessage: 'Enjoy', amount: 5000, gan: '7783', env: ENV as never });
  assert.match(mail, /Keep this email safe\. Anyone with this code can redeem the gift\./);
  assert.ok(!mail.includes('—'), mail);
});
