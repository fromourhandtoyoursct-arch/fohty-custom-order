// The /petite-nails and /kids-nails pages (#44 slice 2, src/routes/size-groups.tsx); their sitemap
// entries are in test/shop-filters.test.ts's exact sitemap list. Runs through the Worker over the in-memory D1.
// Imports the loader hooks first, so it also runs alone with `node --test`.
import '../scripts/ts-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryDb } from './helpers/memory-db.ts';
import { memoryKv } from './helpers/memory-kv.ts';

const { default: worker } = await import('../src/index.ts');

const ORIGIN = 'https://shop.example.test';
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

const set = (id: string, name: string) => ({
  id, name, imageIds: [], categoryIds: [],
  variations: [{ id: `${id}-v`, itemId: id, name: 'Set', priceCents: 3500, currency: 'USD', ordinal: 0 }],
  isArchived: false, updatedAt: '2026-12-01T00:00:00Z', ecomVisible: true,
});
// Mixed order: each page must keep this (the /catalog) order.
const SETS = [
  set('KIDNAME', 'Kids Rainbow'),
  set('GFWPN5OPNCJ4GFRLTG65WVWY', 'Blue Denim w Cherries'),
  set('PLAIN', 'Plain Almond'),
  set('O22V2BTTN55J6SHTPXURFMAA', 'Ice Cream Sprinkles'),
  set('PETNAME', 'Petite Pink'),
  set('COMP', 'Competite Gold'),
  set('HLHKSHC3JDFSVNEITNNEXCFS', "St. Patty's Luck"),
  set('EQOXDDHZGD5BD62IYAEXCRZ3', 'Mocha Ghosts & Webs Square'),
];

async function get(path: string, items = SETS): Promise<Response> {
  // A fresh fetchedAt keeps getCatalog on the cached snapshot (no Square call).
  const snap = { schemaVersion: 2, version: 1, fetchedAt: Date.now(), items, categories: [], imageById: {} };
  const env = {
    DB: memoryDb().db, CACHE: memoryKv({ 'catalog:current': JSON.stringify(snap) }), SITE_ORIGIN: ORIGIN,
    SQUARE_LOCATION_ID: 'L1', EMAIL_FROM_NAME: 'From Our Hand To Yours',
  };
  return worker.fetch(new Request(`${ORIGIN}${path}`), env as never, ctx);
}
async function page(path: string, items = SETS): Promise<string> {
  const res = await get(path, items);
  assert.equal(res.status, 200, `GET ${path}`);
  return res.text();
}
/** The ids of the product cards a page lists, in order. */
const cardIds = (body: string) => [...body.matchAll(/<a class="product-card-link" href="\/product\/([^"]+)"/g)].map((m) => m[1]);

// Catches: a page with the other group's sets, a set in neither group (Plain, "Competite"), a set named
// only by id missing, an order other than /catalog's, the wrong heading, sub line, title, description or
// canonical, or a filter row, Market Street note or consultation hint copied from /catalog.
test('/petite-nails and /kids-nails list only their group, in catalog order, with their heading and meta', async () => {
  const cases = [
    { path: '/petite-nails', ids: ['GFWPN5OPNCJ4GFRLTG65WVWY', 'PETNAME', 'HLHKSHC3JDFSVNEITNNEXCFS'], h1: 'Petite Nails', sub: 'Sized for teens',
      title: 'Petite Press-On Nails for Teens', desc: 'Handcrafted, reusable press-on nails in petite sizes for teens. Made by hand by a Licensed Nail Technician.' },
    { path: '/kids-nails', ids: ['KIDNAME', 'O22V2BTTN55J6SHTPXURFMAA', 'EQOXDDHZGD5BD62IYAEXCRZ3'], h1: 'Kids Nails', sub: 'Sized for pre-teens',
      title: 'Kids Press-On Nails for Pre-Teens', desc: 'Handcrafted, reusable press-on nails in kids sizes for pre-teens. Made by hand by a Licensed Nail Technician.' },
  ];
  for (const c of cases) {
    const body = await page(c.path);
    assert.deepEqual(cardIds(body), c.ids, `GET ${c.path}`);
    assert.match(body, new RegExp(`<div class="pagehead">\\s*<h1 class="shop-head">${c.h1}</h1>\\s*<p class="sub">${c.sub}</p>\\s*</div>\\s*<div class="cgrid">`), `GET ${c.path}`);
    assert.match(body, new RegExp(`<title>${c.title} · From Our Hand To Yours</title>`), `GET ${c.path}`);
    assert.ok(body.includes(`<meta name="description" content="${c.desc}">`), `GET ${c.path}: description`);
    assert.ok(body.includes(`<link rel="canonical" href="${ORIGIN}${c.path}">`), `GET ${c.path}: canonical`);
    assert.doesNotMatch(body, /shop-filter|Market Street|Shop with us in person|—/, `GET ${c.path}`);
  }
});

// Catches: a group with no sets answering 404 or an empty page in place of the end card.
test('a size group with no sets answers 200 with only "More being made by hand soon."', async () => {
  for (const path of ['/petite-nails', '/kids-nails']) {
    const body = await page(path, [set('PLAIN', 'Plain Almond')]);
    assert.deepEqual(cardIds(body), [], `GET ${path}`);
    assert.match(body, /<div class="cgrid">\s*<div class="shop-soon-card">\s*<span>More being made by hand soon\.<\/span>\s*<\/div>\s*<\/div>/, `GET ${path}`);
  }
});
