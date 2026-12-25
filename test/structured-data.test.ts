// Issue #39 slice 3: share images and JSON-LD. Layout writes og:image and twitter:card and an
// optional application/ld+json block (src/views/layout.tsx); a product page carries a schema.org
// Product (src/routes/product.tsx) and the homepage an Organization (src/routes/home.tsx).
// Runs through the Worker over the in-memory D1 and a stub catalog cache.
// Imports the loader hooks first, so it also runs alone with `node --test`.
import '../scripts/ts-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryDb } from './helpers/memory-db.ts';
import { memoryKv } from './helpers/memory-kv.ts';

const { default: worker } = await import('../src/index.ts');
const { jsonLdScript, INSTAGRAM_URL, FACEBOOK_URL } = await import('../src/views/layout.tsx');

const ORIGIN = 'https://shop.example.test';
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const EVIL = 'Ruby </script><script>alert(1)</script> Set';
/** I1: two photos (one site-relative), two variations at different prices, no description. I2: a description. */
const SNAP = {
  schemaVersion: 2, version: 1, fetchedAt: Date.now(), categories: [],
  imageById: {
    P1: { id: 'P1', url: 'https://img.example.test/ruby-1.jpg' },
    P2: { id: 'P2', url: '/media/ruby-2.jpg' },
  },
  items: [
    {
      id: 'I1', name: EVIL, imageIds: ['P1', 'P2'], categoryIds: [], isArchived: false, updatedAt: '', ecomVisible: true,
      variations: [
        { id: 'V1', itemId: 'I1', name: 'Short', priceCents: 2999, currency: 'USD', ordinal: 0, sku: 'SKU-1' },
        { id: 'V2', itemId: 'I1', name: 'Long', priceCents: 3450, currency: 'USD', ordinal: 1 },
      ],
    },
    {
      id: 'I2', name: 'Pearl Set', description: 'Soft pearl tips.', imageIds: [], categoryIds: [], isArchived: false,
      updatedAt: '', ecomVisible: true,
      variations: [{ id: 'V3', itemId: 'I2', name: '', priceCents: 2500, currency: 'USD', ordinal: 0 }],
    },
  ],
};

/** GET each path over one in-memory D1 and return each page's status and HTML. */
async function pages(paths: string[]): Promise<Record<string, { status: number; html: string }>> {
  const env = {
    DB: memoryDb().db, CACHE: memoryKv({ 'catalog:current': JSON.stringify(SNAP) }), SITE_ORIGIN: ORIGIN,
    SQUARE_LOCATION_ID: 'L1', EMAIL_FROM_NAME: 'From Our Hand To Yours',
  };
  const out: Record<string, { status: number; html: string }> = {};
  for (const path of paths) {
    const res = await worker.fetch(new Request(`${ORIGIN}${path}`), env as never, ctx);
    out[path] = { status: res.status, html: await res.text() };
  }
  return out;
}

/** Every application/ld+json block on the page, parsed. */
function jsonLd(html: string): any[] {
  return [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]!));
}

function ogImage(html: string): string | undefined {
  return html.match(/<meta property="og:image" content="([^"]*)">/)?.[1];
}

const got = await pages(['/', '/product/I1', '/product/I2']);

// Catches: JSON written raw into the script tag, so a name with </script> closes it and the rest runs as HTML.
test('jsonLdScript keeps a </script> name inside the JSON, which parses back to the same value', () => {
  const out = String(jsonLdScript({ name: EVIL }));
  const body = out.slice('<script type="application/ld+json">'.length, -'</script>'.length);
  assert.ok(out.startsWith('<script type="application/ld+json">') && out.endsWith('</script>'), out);
  assert.ok(!body.includes('<'), `a raw < is left in the JSON: ${body}`);
  assert.deepEqual(JSON.parse(body), { name: EVIL });
});

// Catches: Product data missing or drifting from the Square catalog (name, price, currency, one Offer per
// variation), relative image addresses, or an invented rating, review or identifier.
test('a product page has one Product whose name and Offers equal the catalog', () => {
  const page = got['/product/I1']!;
  assert.equal(page.status, 200);
  const blocks = jsonLd(page.html);
  assert.equal(blocks.length, 1, 'one JSON-LD block');
  const p = blocks[0];
  assert.equal(p['@type'], 'Product');
  assert.equal(p.name, EVIL);
  assert.deepEqual(p.image, ['https://img.example.test/ruby-1.jpg', `${ORIGIN}/media/ruby-2.jpg`]);
  assert.equal(p.url, `${ORIGIN}/product/I1`);
  assert.deepEqual(p.brand, { '@type': 'Brand', name: 'From Our Hand To Yours' });
  assert.equal('description' in p, false, 'no description when Square has none');
  assert.deepEqual(p.offers.map((o: any) => [o.price, o.priceCurrency]), [['29.99', 'USD'], ['34.50', 'USD']]);
  for (const o of p.offers) {
    assert.equal(o['@type'], 'Offer');
    assert.equal(o.availability, 'https://schema.org/InStock');
    assert.equal(o.itemCondition, 'https://schema.org/NewCondition');
  }
  for (const key of ['aggregateRating', 'review', 'sku', 'gtin', 'gtin13', 'mpn']) {
    assert.equal(JSON.stringify(p).includes(`"${key}"`), false, `Product has ${key}`);
  }
});

// Catches: Square's description left out, or the share image falling back to the logo on a product with photos.
test('a product with a Square description carries it; a product share image is its first photo', () => {
  assert.equal(jsonLd(got['/product/I2']!.html)[0].description, 'Soft pearl tips.');
  assert.equal(ogImage(got['/product/I1']!.html), 'https://img.example.test/ruby-1.jpg');
  assert.match(got['/product/I1']!.html, /<meta name="twitter:card" content="summary_large_image">/);
});

// Catches: no Organization data on the homepage, links that differ from the footer, or a relative og:image.
test('GET / has one Organization with the footer social links and an absolute logo share image', () => {
  const page = got['/']!;
  assert.equal(page.status, 200);
  const blocks = jsonLd(page.html);
  assert.equal(blocks.length, 1, 'one JSON-LD block');
  assert.deepEqual(blocks[0], {
    '@context': 'https://schema.org', '@type': 'Organization', name: 'From Our Hand To Yours',
    url: ORIGIN, logo: `${ORIGIN}/assets/logo-512.png`, sameAs: [INSTAGRAM_URL, FACEBOOK_URL],
  });
  for (const link of [INSTAGRAM_URL, FACEBOOK_URL]) assert.ok(page.html.includes(`class="footer-icon" href="${link}"`), link);
  assert.equal(ogImage(page.html), `${ORIGIN}/assets/logo-512.png`);
});
