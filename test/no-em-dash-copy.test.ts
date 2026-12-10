// Issue #9 (slice 3): the brand rules allow no em dash in text customers read, and a
// value not known yet shows nothing or "$0.00", never a dash. Before the fix the bag
// drawer showed "—" for subtotal and shipping until the bag loaded, the sign-in email
// signed off "— <name>", and a custom order with no shape or length was listed on
// /account/custom-orders as "— · —"; product and search pages printed one too. The
// account, product and search routes use extensionless imports Node cannot load, so
// they are bundled once with esbuild (as test/cart-shipping.test.ts does), behind a
// stub that signs the user in, over the in-memory D1 and a stub catalog cache.
import '../scripts/ts-hooks.mjs';
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { memoryDb, addUser } from './helpers/memory-db.ts';

const { Layout } = await import('../src/views/layout.tsx');
const { magicLinkEmail } = await import('../src/lib/email.ts');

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
const CATALOG_ENV = { ...ENV, CACHE: { get: async (k: string) => (k === 'catalog:current' ? CATALOG : null), put: async () => {} } };

before(async () => {
  const out = await build({
    stdin: {
      contents: `import { Hono } from 'hono';
        import account from './src/routes/account.tsx';
        import product from './src/routes/product.tsx';
        import search from './src/routes/search.tsx';
        const app = new Hono();
        app.use('*', async (c, next) => { c.set('user_id', 1); await next(); });
        app.route('/account', account);
        app.route('/product', product);
        app.route('/search', search);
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
