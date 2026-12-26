// The shop as /catalog and /product/:id render it over one cached Square catalog
// snapshot: a one-photo product's full-size photo, the Shape, Length and Size filters and
// the hidden MSC category label and page (issues #6, #0), and the Square items on the
// HIDDEN_ITEM_IDS list (issue #10). The routes are bundled once with
// esbuild (installed with wrangler) and driven with app.request().
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { memoryDb } from './helpers/memory-db.ts';

type App = { request: (path: string, init: RequestInit, env: object, ctx: object) => Promise<Response> };
let catalog: App;
let product: App;
let sitemap: App;
let search: App;

const variation = (id: string) => ({ id: `${id}-v`, itemId: id, name: 'Set', priceCents: 3500, currency: 'USD', ordinal: 0 });
const item = (id: string, name: string, imageIds: string[], categoryIds: string[], descriptionPlaintext?: string) => ({
  id, name, descriptionPlaintext, imageIds, categoryIds, variations: [variation(id)],
  isArchived: false, updatedAt: '2026-12-01T00:00:00Z', ecomVisible: true,
});
const category = (id: string, name: string) => ({ id, name, isTopLevel: true, onlineVisible: true });
const image = (id: string) => ({ id, url: `https://img.test/${id}.jpg` });

const SNAPSHOT = {
  schemaVersion: 2,
  version: 1,
  items: [
    // No shape word anywhere: the product page shows the default "Shape: Almond".
    item('BLUE', 'Blue Denim w Cherries', ['I1'], ['MSC']),
    // Two shapes in the name; a description that names a length and a shape counts for neither.
    item('PINK', 'Pink Coffin Holiday Set', ['I2', 'I3'], ['SUMMER'], 'Long-lasting gel finish, all year round.'),
    // Length and both shapes come only from its Square categories.
    item('GOLD', 'Gold Sparkle', ['I4'], ['LONG', 'SUMMER', 'STILETTO', 'HOLIDAY']),
    // An in-person-only Square item that Square still marks ecom VISIBLE (issue #10).
    item('CONSULT', 'Heather -Booth Merch Consult', ['I4'], ['SUMMER']),
    // Size groups (issue #44): Petite by its listed id (no "Petite" in the name, so not
    // Short either), Kids by the word in its name.
    item('GFWPN5OPNCJ4GFRLTG65WVWY', 'Cherry Denim', ['I4'], ['SUMMER']),
    item('KIDS1', 'Kids Rainbow', ['I4'], ['SUMMER']),
    // Petite by the word in its name, which also makes it Short; Square by its name.
    item('PETITE1', 'Converse Square (Petite)', ['I4'], ['SUMMER']),
  ],
  categories: [
    category('MSC', 'MSC Inventory'), category('SUMMER', 'Summer'), category('LONG', 'Long'),
    category('STILETTO', 'Stiletto'), category('HOLIDAY', 'Holiday'),
  ],
  imageById: { I1: image('I1'), I2: image('I2'), I3: image('I3'), I4: image('I4') },
};

before(async () => {
  const out = await build({
    entryPoints: [
      'src/routes/catalog.tsx', 'src/routes/product.tsx', 'src/routes/sitemap.ts', 'src/routes/search.tsx',
    ],
    bundle: true, format: 'esm', platform: 'node', write: false, outdir: 'out', logLevel: 'silent',
  });
  const load = async (name: string) => {
    const file = out.outputFiles.find((f) => f.path.endsWith(`${name}.js`));
    assert.ok(file, `no bundle for ${name}`);
    return (await import(`data:text/javascript;base64,${Buffer.from(file.text).toString('base64')}`)).default as App;
  };
  catalog = await load('catalog');
  product = await load('product');
  sitemap = await load('sitemap');
  search = await load('search');
});

async function request(app: App, path: string, vars: object = {}): Promise<Response> {
  // A fresh fetchedAt keeps getCatalog on the cached snapshot (no Square call).
  const snap = { ...SNAPSHOT, fetchedAt: Date.now() };
  const kv = { get: async (key: string) => (key === 'catalog:current' ? snap : null), put: async () => undefined, delete: async () => undefined };
  // The shop pages read the Ready to ship switches (ready_sets) from D1.
  const env = { DB: memoryDb().db, CACHE: kv, SESSIONS: kv, SITE_ORIGIN: 'https://example.test', SQUARE_LOCATION_ID: 'L1', ...vars };
  return app.request(path, {}, env, { waitUntil: () => undefined, passThroughOnException() {} });
}

async function page(app: App, path: string): Promise<string> {
  const res = await request(app, path);
  assert.equal(res.status, 200, `GET ${path}`);
  return res.text();
}

/** The product names a /catalog page lists, in order. */
async function listed(path: string): Promise<string[]> {
  const html = await page(catalog, path);
  return ['Blue Denim w Cherries', 'Pink Coffin Holiday Set', 'Gold Sparkle'].filter((n) => html.includes(n));
}

// Bug (issue #31): the Shape row had Round, Squoval and Stiletto buttons that show no sets.
test('the Shape row has Almond, Coffin, Oval, Square and Holiday, in order, and no Round, Squoval or Stiletto', async () => {
  const html = await page(catalog, '/');
  const row = html.match(/shop-filter-label">Shape:<\/span>([\s\S]*?)<\/div>/);
  assert.ok(row, 'GET /catalog: no Shape row');
  const buttons = [...row[1].matchAll(/class="shop-pill[^"]*">([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(buttons, ['Almond', 'Coffin', 'Oval', 'Square', 'Holiday']);
});

// Bug: the gallery's 80px thumbnail column held the main image when a product had one photo.
test('a one-photo product page drops the thumbnail column; two photos keep it', async () => {
  const one = await page(product, '/BLUE');
  assert.match(one, /class="pdp-gallery pdp-gallery-single"/, 'GET /BLUE');
  assert.doesNotMatch(one, /data-pdp-thumb/, 'GET /BLUE');
  const two = await page(product, '/PINK');
  assert.match(two, /class="pdp-gallery"/, 'GET /PINK');
  assert.match(two, /data-pdp-thumb/, 'GET /PINK');
  // No layout runs in this test, so the stylesheet rule that gives the single
  // gallery one full-width column is checked as text.
  const css = readFileSync('public/global.css', 'utf8');
  assert.match(css, /\.pdp-gallery-single \{ grid-template-columns: 1fr; \}/);
});

// Bug: the product page printed the Square category "MSC INVENTORY".
test('the product page shows no label for an MSC category and keeps other category labels', async () => {
  const blue = await page(product, '/BLUE');
  assert.doesNotMatch(blue, /MSC|Market Street/i, 'GET /BLUE');
  assert.doesNotMatch(blue, /pdp-category/, 'GET /BLUE');
  assert.match(await page(product, '/PINK'), /<p class="pdp-category">SUMMER<\/p>/, 'GET /PINK');
});

// Bug (#44 D4): every product page said "All sizes XS through XL included.", which is not
// true of Petite and Kids sets; the GOLD case catches a fix that drops the line elsewhere.
test('a Petite and a Kids page have their own size line and no XS through XL line; other sets keep it', async () => {
  const line = (text: string) => new RegExp(`<p class="pdp-spec-included">\\s*<svg[\\s\\S]*?</svg>\\s*<span>${text}</span>\\s*</p>`);
  const xl = /All sizes XS through XL included\./;
  const petite = await page(product, '/GFWPN5OPNCJ4GFRLTG65WVWY');
  assert.match(petite, line('Petite, for teens\\.'), 'GET /product/GFWPN5OPNCJ4GFRLTG65WVWY');
  assert.doesNotMatch(petite, xl, 'GET /product/GFWPN5OPNCJ4GFRLTG65WVWY');
  const kids = await page(product, '/KIDS1');
  assert.match(kids, line('Kids, for pre-teens\\.'), 'GET /product/KIDS1');
  assert.doesNotMatch(kids, xl, 'GET /product/KIDS1');
  assert.match(await page(product, '/GOLD'), line('All sizes XS through XL included\\.'), 'GET /product/GOLD');
});

// Bug: /catalog/<MSC id> printed "MSC Inventory" as its title and heading, and the sitemap linked it.
test('the MSC category page is not found and the sitemap does not link it; other categories keep their page', async () => {
  const msc = await request(catalog, '/MSC');
  assert.equal(msc.status, 404, 'GET /catalog/MSC');
  // The name, not "MSC": the fixture's id is "MSC" and the 404 page's canonical link echoes the path.
  assert.doesNotMatch(await msc.text(), /MSC Inventory/i, 'GET /catalog/MSC');
  assert.match(await page(catalog, '/SUMMER'), /<h1 class="shop-head">Summer<\/h1>/, 'GET /catalog/SUMMER');
  const xml = await page(sitemap, '/sitemap.xml');
  assert.match(xml, /\/catalog\/SUMMER</, 'GET /sitemap.xml');
  assert.doesNotMatch(xml, /\/catalog\/MSC</, 'GET /sitemap.xml');
});

// Catches (#42): the in-person note missing from /catalog, placed before the grid, dropped when
// a filter finds no sets, or shown on a category page, where Market Street must stay unnamed.
test('/catalog ends with the Market Street Creatives note, also with no sets; a category page has none', async () => {
  const note = '<div class="shop-visit">\\s*<h2>Shop with us in person</h2>\\s*<p>Find our press-on nails at '
    + '<a href="https://marketstreetcreatives\\.ricoconsign\\.com/" target="_blank" rel="noopener">Market Street Creatives</a>, '
    + '100 Lawton Street, Torrington, Connecticut\\.</p>\\s*</div>';
  const all = await page(catalog, '/');
  assert.match(all, new RegExp(`<span>More being made by hand soon\\.</span>\\s*</div>\\s*</div>\\s*${note}`), 'GET /catalog');
  // No set is Medium (the Petite fixture made Short non-empty).
  const none = await page(catalog, '/?length=Medium');
  assert.match(none, new RegExp(`Clear filters</a>\\s*</div>\\s*${note}`), 'GET /catalog?length=Medium');
  assert.doesNotMatch(await page(catalog, '/SUMMER'), /Market Street/i, 'GET /catalog/SUMMER');
});

// Bug (#39 D3): the sitemap listed /gift-cards, which redirects, and left out /about; the exact
// list also catches a fix that drops an existing entry or a set's /product/<id> address, or
// leaves out /petite-nails or /kids-nails (#44).
test('the sitemap lists /about, the size group pages and every set, and no /gift-cards, and keeps its other entries', async () => {
  const res = await request(sitemap, '/sitemap.xml', { CONSULTATION_URL: 'https://calendly.com/example/15min' });
  assert.equal(res.status, 200, 'GET /sitemap.xml');
  const locs = [...(await res.text()).matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1].replace('https://example.test', ''));
  const expected = [
    '/', '/catalog', '/petite-nails', '/kids-nails', '/subscriptions', '/about', '/custom-order', '/consultation',
    ...SNAPSHOT.categories.filter((c) => c.id !== 'MSC').map((c) => `/catalog/${c.id}`),
    ...SNAPSHOT.items.map((it) => `/product/${it.id}`),
  ];
  assert.deepEqual(locs, expected, 'GET /sitemap.xml');
});

// Bug: the filters matched the word in the name, so "Shape: Almond" sets were not under Almond.
test('the Shape filter lists each set under the shape its product page shows', async () => {
  assert.match(await page(product, '/BLUE'), /pdp-spec-value">Almond</, 'GET /BLUE');
  assert.deepEqual(await listed('/?shape=Almond'), ['Blue Denim w Cherries']);
  assert.match(await page(product, '/GOLD'), /pdp-spec-value">Stiletto</, 'GET /GOLD');
  assert.deepEqual(await listed('/?shape=Coffin'), ['Pink Coffin Holiday Set']);
  assert.deepEqual(await listed('/?shape=Stiletto'), ['Gold Sparkle']);
  // Review E1: a set that names a shape and Holiday (by name or by category) is under both.
  assert.deepEqual(await listed('/?shape=Holiday'), ['Pink Coffin Holiday Set', 'Gold Sparkle']);
  // Review E2: "all year round" in Pink's description is not the Round shape.
  assert.deepEqual(await listed('/?shape=Round'), []);
});

// Bug: the Length filter ignored the Square category that names the length.
test('the Length filter uses the Square category; a set with no length shows only under All', async () => {
  // Review E2: Pink's "Long-lasting" description does not make it a Long set.
  assert.deepEqual(await listed('/?length=Long'), ['Gold Sparkle']);
  assert.deepEqual(await listed('/?length=Short'), []);
  assert.deepEqual(await listed('/'), ['Blue Denim w Cherries', 'Pink Coffin Holiday Set', 'Gold Sparkle']);
});

/** The size group sets a /catalog page lists, in order. */
async function listedSizes(path: string): Promise<string[]> {
  const html = await page(catalog, path);
  return ['Cherry Denim', 'Kids Rainbow', 'Converse Square (Petite)'].filter((n) => html.includes(n));
}

/** A filter row's buttons as [text, href, active], from a /catalog page. */
function pills(html: string, label: string): [string, string, boolean][] {
  const row = html.match(new RegExp(`shop-filter-label">${label}:</span>([\\s\\S]*?)</div>`));
  assert.ok(row, `no ${label} row`);
  return [...row[1].matchAll(/<a href="([^"]*)" class="shop-pill ([^"]*)">([^<]+)</g)]
    .map((m) => [m[3], m[1].replace(/&amp;/g, '&'), m[2].trim() === 'on']);
}

// Bug (#44 D3): /catalog had no Size row, so Petite and Kids sets were mixed in with the others.
test('the Size row follows Shape with Petite (teens) and Kids (pre-teens), no All, and the active one clears it', async () => {
  const plain = await page(catalog, '/');
  assert.ok(plain.indexOf('>Shape:<') < plain.indexOf('>Size:<'), 'GET /catalog: Size row is not after Shape');
  assert.deepEqual(pills(plain, 'Size'), [
    ['Petite (teens)', '/catalog?size=Petite', false],
    ['Kids (pre-teens)', '/catalog?size=Kids', false],
  ], 'GET /catalog');
  // Catches an active pill that sets size again, as the Shape row's do, in place of removing it.
  assert.deepEqual(pills(await page(catalog, '/?size=kids'), 'Size'), [
    ['Petite (teens)', '/catalog?size=Petite', false],
    ['Kids (pre-teens)', '/catalog', true],
  ], 'GET /catalog?size=kids');
});

// Bug (#44 D3): the size filter must use itemSizeGroup (name word or listed id) and combine
// with the other filters; a bad size must not empty the shop or reach the pill links.
test('size=Petite and size=Kids filter by size group, combine with length, shape and q, and an unknown size is ignored', async () => {
  assert.deepEqual(await listedSizes('/?size=Petite'), ['Cherry Denim', 'Converse Square (Petite)']);
  assert.deepEqual(await listedSizes('/?size=Kids'), ['Kids Rainbow']);
  assert.deepEqual(await listedSizes('/?size=Petite&length=Short'), ['Converse Square (Petite)']);
  assert.deepEqual(await listedSizes('/?size=Petite&shape=Square'), ['Converse Square (Petite)']);
  assert.deepEqual(await listedSizes('/?size=Petite&q=cherry'), ['Cherry Denim']);
  assert.deepEqual(await listedSizes('/?size=Kids&shape=Square'), []);
  // The Petite word still counts as Short in the Length row, with or without a size.
  assert.deepEqual(await listedSizes('/?length=Short'), ['Converse Square (Petite)']);
  const bogus = await page(catalog, '/?size=Adult&shape=Almond');
  assert.deepEqual(await listedSizes('/?size=Adult'), ['Cherry Denim', 'Kids Rainbow', 'Converse Square (Petite)']);
  assert.doesNotMatch(bogus, /size=Adult/, 'GET /catalog?size=Adult&shape=Almond');
  assert.ok(pills(bogus, 'Size').every(([, , on]) => !on), 'GET /catalog?size=Adult: a Size pill is active');
});

// Bug (#44 D3): a pill link that dropped another row's value lost that filter on click.
test('the Length, Shape and Size pill links keep each other\'s values and the search text', async () => {
  const html = await page(catalog, '/?q=e&length=Short&shape=Square&size=Petite');
  const params = (href: string) => Object.fromEntries(new URL(href, 'https://x.test').searchParams);
  const rows: [string, string, Record<string, string>][] = [
    ['Length', 'length', { q: 'e', shape: 'Square', size: 'Petite' }],
    ['Shape', 'shape', { q: 'e', length: 'Short', size: 'Petite' }],
    ['Size', 'size', { q: 'e', length: 'Short', shape: 'Square' }],
  ];
  for (const [label, own, others] of rows) {
    for (const [text, href] of pills(html, label)) {
      const { [own]: _, ...rest } = params(href);
      assert.deepEqual(rest, others, `${label} pill ${text}: ${href}`);
    }
  }
});

// Bug (issue #10): the site showed every ecom-VISIBLE Square item, so the in-person
// "Heather -Booth Merch Consult" was sold online as a nail set. The list has two ids and
// spaces, as a hand-typed wrangler var can; the unset list must hide nothing.
test('items on HIDDEN_ITEM_IDS are left out of the shop and search, and their page is not found', async () => {
  const hidden = { HIDDEN_ITEM_IDS: ' NOPE , CONSULT ' };
  const get = async (app: App, path: string, vars: object) => {
    const res = await request(app, path, vars);
    return { status: res.status, html: await res.text() };
  };
  for (const [app, path] of [[catalog, '/'], [search, '/?q=e']] as const) {
    const on = await get(app, path, hidden);
    assert.equal(on.status, 200, `GET ${path} hidden`);
    assert.doesNotMatch(on.html, /Merch Consult/, `GET ${path} hidden`);
    assert.match(on.html, /Gold Sparkle/, `GET ${path} hidden`);
    assert.match((await get(app, path, {})).html, /Merch Consult/, `GET ${path} unset`);
  }
  assert.equal((await get(product, '/CONSULT', hidden)).status, 404, 'GET /product/CONSULT hidden');
  assert.equal((await get(product, '/GOLD', hidden)).status, 200, 'GET /product/GOLD hidden');
  assert.equal((await get(product, '/CONSULT', {})).status, 200, 'GET /product/CONSULT unset');
});

// Bug (issue #47): live search rounded with toFixed(0), so a $29.99 set showed as "$30".
test('live search shows the exact price, as the product cards do', async () => {
  const snap = { ...SNAPSHOT, fetchedAt: Date.now(), items: [{ ...SNAPSHOT.items[1], variations: [{ ...variation('PINK'), priceCents: 2999 }] }] };
  const kv = { get: async (key: string) => (key === 'catalog:current' ? snap : null), put: async () => undefined };
  const res = await catalog.request('/search.json?q=pink', {}, { CACHE: kv, SQUARE_LOCATION_ID: 'L1' }, { waitUntil: () => undefined, passThroughOnException() {} });
  const body = await res.json() as { results: { price: string }[] };
  assert.deepEqual(body.results.map((r) => r.price), ['$29.99'], 'GET /catalog/search.json?q=pink for a 2999 cent set');
});
