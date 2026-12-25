// Issue #41: the owner's approved title and description on six pages. Layout (src/views/layout.tsx)
// writes each into <title>, the description meta tag and og:title/og:description, with
// " · From Our Hand To Yours" after the title on every page, the homepage too.
// Runs through the Worker over the in-memory D1 and a stub catalog cache, signed in for /custom-order.
// Imports the loader hooks first, so it also runs alone with `node --test`.
import '../scripts/ts-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryDb, signIn } from './helpers/memory-db.ts';
import { memoryKv } from './helpers/memory-kv.ts';

const { default: worker } = await import('../src/index.ts');

const ORIGIN = 'https://shop.example.test';
const BRAND = 'From Our Hand To Yours';
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
/** One category and one set in it, so /catalog/C1 and /product/I1 render; a fresh snapshot keeps getCatalog off Square. */
const SNAP = {
  schemaVersion: 2, version: 1, fetchedAt: Date.now(), imageById: {},
  categories: [{ id: 'C1', name: 'Coffin' }],
  items: [{
    id: 'I1', name: 'Ruby Set', imageIds: [], categoryIds: ['C1'], isArchived: false, updatedAt: '', ecomVisible: true,
    variations: [{ id: 'V1', itemId: 'I1', name: 'Medium', priceCents: 2999, currency: 'USD', ordinal: 0 }],
  }],
};

/** The approved words (issue #41 Design) as the HTML carries them: the homepage's "&" is escaped. */
const APPROVED: [string, string, string][] = [
  ['/', 'Handcrafted Press-On Nails &amp; Custom Sets',
    'Reusable press-on nails, handcrafted by a Licensed Nail Technician. Shop ready-made sets with 24 nails in sizes XS to XL, or design your own.'],
  ['/catalog', 'Shop Handcrafted Press-On Nail Sets',
    'Browse reusable press-on nail sets in almond, coffin, oval and square. Every set is made by hand and comes with 24 nails, sizes XS to XL.'],
  ['/subscriptions', 'Monthly Press-On Nail Subscription',
    'A new handcrafted press-on nail set in your mailbox every month. Choose a 3 or 6 month plan, from $36 a set.'],
  ['/custom-order', 'Custom Press-On Nails, Made by Hand',
    'Design your own press-on nails for any occasion. Choose the shape, length, colors and style, and we make them by hand.'],
  ['/about', 'Our Story: Press-On Nails Made by Hand',
    'Two best friends turned a shared passion into press-on nails, handcrafted by a Licensed Nail Technician.'],
  ['/consultation', 'Free Press-On Nail Consultation',
    'New to press-ons? Book a free 15 minute video call with a Licensed Nail Technician.'],
];

/** The page's <title>, description, og:title and og:description, as the HTML carries them. */
function head(html: string) {
  return {
    title: html.match(/<title>([^<]*)<\/title>/)?.[1],
    description: html.match(/<meta name="description" content="([^"]*)">/)?.[1],
    ogTitle: html.match(/<meta property="og:title" content="([^"]*)">/)?.[1],
    ogDescription: html.match(/<meta property="og:description" content="([^"]*)">/)?.[1],
  };
}

/** GET each path over one in-memory D1, signed in, and return each page's status and HTML. */
async function pages(paths: string[]): Promise<{ path: string; status: number; html: string }[]> {
  const m = memoryDb();
  const { token } = await signIn(m.sql, 'ana@example.test');
  const env = {
    DB: m.db, SITE_ORIGIN: ORIGIN, SQUARE_LOCATION_ID: 'L1', EMAIL_FROM_NAME: BRAND,
    // /consultation is a 404 until CONSULTATION_URL is a Calendly address (src/lib/consultation.ts).
    CONSULTATION_URL: 'https://calendly.com/example/15min',
    CACHE: memoryKv({ 'catalog:current': JSON.stringify(SNAP) }),
  };
  const out = [];
  for (const path of paths) {
    const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { headers: { cookie: `__Host-session=${token}` } }), env as never, ctx);
    out.push({ path, status: res.status, html: await res.text() });
  }
  return out;
}

// Catches: a page left on its old short title or description, the brand dropped after the
// homepage title (the old title === brand special case), or og tags that no longer follow.
test('the six pages carry the approved title, with the brand after it, and description', async () => {
  const got = await pages(APPROVED.map(([path]) => path));
  for (const [i, [path, title, description]] of APPROVED.entries()) {
    const { status, html } = got[i];
    assert.equal(status, 200, `GET ${path} status`);
    const t = `${title} · ${BRAND}`;
    assert.deepEqual(head(html), { title: t, description, ogTitle: t, ogDescription: description }, `GET ${path} head tags`);
  }
});

// Catches: the approved shop words leaking onto a category or product page, which keep their own name as title.
test('a category page and a product page keep their own titles', async () => {
  const [cat, product] = await pages(['/catalog/C1', '/product/I1']);
  assert.equal(head(cat.html).title, `Coffin · ${BRAND}`, 'GET /catalog/C1 title');
  assert.equal(head(product.html).title, `Ruby Set · ${BRAND}`, 'GET /product/I1 title');
});
