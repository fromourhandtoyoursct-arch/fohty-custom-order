// The free consultation page (#35 slice 1, src/routes/consultation.tsx) and its gate,
// consultationUrl (src/lib/consultation.ts): only an https://calendly.com/ CONSULTATION_URL
// shows the page, its sitemap entry, the menu entry (#35 slice 2, src/views/layout.tsx) and the
// consultationLine links on /catalog, /custom-order and /subscriptions. Runs through the Worker over the in-memory D1.
// Imports the loader hooks first, so it also runs alone with `node --test`.
import '../scripts/ts-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryDb, signIn } from './helpers/memory-db.ts';
import { memoryKv } from './helpers/memory-kv.ts';
import { consultationUrl } from '../src/lib/consultation.ts';
import { wranglerConfig } from './helpers/wrangler-config.ts';

const { default: worker } = await import('../src/index.ts');

const ORIGIN = 'https://shop.example.test';
const BOOKING = 'https://calendly.com/example/15min';
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
// A fresh catalog snapshot keeps getCatalog (sitemap) off Square.
const SNAP = { schemaVersion: 2, version: 1, fetchedAt: Date.now(), items: [], categories: [], imageById: {} };

function get(path: string, consultation: string | undefined): Promise<Response> {
  const env = {
    DB: memoryDb().db, CACHE: memoryKv({ 'catalog:current': JSON.stringify(SNAP) }), SITE_ORIGIN: ORIGIN,
    SQUARE_LOCATION_ID: 'L1', EMAIL_FROM_NAME: 'From Our Hand To Yours', CONSULTATION_URL: consultation,
  };
  return worker.fetch(new Request(`${ORIGIN}${path}`), env as never, ctx);
}

// Bug: a non-Calendly or look-alike address would offer a booking the studio cannot take.
test('consultationUrl returns only an https://calendly.com/ address', () => {
  assert.equal(consultationUrl({ CONSULTATION_URL: BOOKING }), BOOKING);
  for (const bad of [undefined, '', 'http://calendly.com/example', 'https://calendly.com.evil.test/x', 'https://example.com/calendly.com/', ' https://calendly.com/x']) {
    assert.equal(consultationUrl({ CONSULTATION_URL: bad }), undefined, `CONSULTATION_URL=${JSON.stringify(bad)}`);
  }
});

// Bug (#36): an empty or mistyped shipped CONSULTATION_URL keeps /consultation hidden in production.
test('wrangler.jsonc ships the live Calendly booking page as CONSULTATION_URL', () => {
  assert.equal(consultationUrl(wranglerConfig().vars), 'https://calendly.com/fromourhandtoyours-ct/free-consultation');
});

// Bug: the page could drift from the owner's approved wording or the button lose its booking link.
test('with a Calendly URL set, GET /consultation shows the approved wording and links the button to it', async () => {
  const res = await get('/consultation', BOOKING);
  assert.equal(res.status, 200, 'GET /consultation');
  const body = await res.text();
  for (const text of [
    `<h1>New to press-ons? Let's talk.</h1>`,
    '<p>Not sure if press-ons are right for you? Have questions about hygiene, allergies or how to use our sets? Book a free 15 minute consultation with our Licensed Nail Technician.</p>',
    "<p>It's a video call. Pick a time and your link comes by email.</p>",
    `<a class="btn btn-primary" href="${BOOKING}" target="_blank" rel="noopener">Book my free consultation</a>`,
    '<p class="hint hint-muted">We can share what is in our products, but we cannot give medical advice. If you have a known allergy, please check with your doctor first.</p>',
  ]) assert.ok(body.includes(text), `GET /consultation lacks ${text}`);
  assert.doesNotMatch(body, /<script[^>]*calendly/i, 'GET /consultation loads a Calendly script');
  assert.doesNotMatch(body, /—/, 'GET /consultation has an em dash');
  assert.doesNotMatch(res.headers.get('content-security-policy') ?? '', /calendly/i, 'GET /consultation CSP names Calendly');
});

// Bug: with no usable booking page the site would still offer /consultation.
test('with CONSULTATION_URL empty or not Calendly, GET /consultation is not found', async () => {
  for (const url of ['', 'https://example.com/book']) {
    assert.equal((await get('/consultation', url)).status, 404, `GET /consultation with CONSULTATION_URL=${JSON.stringify(url)}`);
  }
});

// Bug: the sitemap could list a page that answers 404, or leave out one that is live.
test('the sitemap lists /consultation only with a Calendly URL set', async () => {
  assert.match(await (await get('/sitemap.xml', BOOKING)).text(), /\/consultation</, 'GET /sitemap.xml with a Calendly URL');
  assert.doesNotMatch(await (await get('/sitemap.xml', '')).text(), /\/consultation</, 'GET /sitemap.xml with CONSULTATION_URL empty');
});

/** GET each path signed in (/custom-order needs an account) over one in-memory D1. */
async function signedInPages(paths: string[], consultation: string): Promise<string[]> {
  const m = memoryDb();
  const { token } = await signIn(m.sql, 'ana@example.test');
  const env = {
    DB: m.db, CACHE: memoryKv({ 'catalog:current': JSON.stringify(SNAP) }), SITE_ORIGIN: ORIGIN,
    SQUARE_LOCATION_ID: 'L1', EMAIL_FROM_NAME: 'From Our Hand To Yours', CONSULTATION_URL: consultation,
  };
  return Promise.all(paths.map(async (path) => {
    const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { headers: { cookie: `__Host-session=${token}` } }), env as never, ctx);
    assert.equal(res.status, 200, `GET ${path}`);
    return res.text();
  }));
}

const LINE = '>Not sure if press-ons are right for you? <a href="/consultation">Book a free 15 minute consultation.</a></p>';
const PAGES = ['/', '/catalog', '/custom-order', '/subscriptions'];

/** The position of `text` in `body`, failing the test when it is absent. */
function at(body: string, text: string, where: string): number {
  const i = body.indexOf(text);
  assert.ok(i >= 0, `${where} lacks ${text}`);
  return i;
}

// Bug: the menu entry could be missing from the header or the phone menu, or sit out of order;
// a page could lose its consultation line, or show it in the wrong place or style.
test('with a Calendly URL set, every page has Free Consultation after Custom Order and the three pages link to it', async () => {
  const bodies = await signedInPages(PAGES, BOOKING);
  bodies.forEach((body, i) => {
    const desktop = body.match(/<nav class="header-nav" aria-label="Primary">([\s\S]*?)<\/nav>/)![1];
    const menu = body.match(/<nav class="drawer" id="site-menu" data-menu hidden[^>]*>([\s\S]*?)<\/nav>/)![1];
    for (const [where, nav] of [['header', desktop], ['menu', menu]]) {
      const links = [...nav.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((m) => [m[1], m[2]]);
      assert.deepEqual(links.slice(-2), [['/custom-order', 'Custom Order'], ['/consultation', 'Free Consultation']], `GET ${PAGES[i]} ${where}`);
    }
    assert.doesNotMatch(body, /—/, `GET ${PAGES[i]} has an em dash`);
    // Without .header-booking the five entries keep the 980px menu breakpoint and overlap.
    assert.ok(body.includes('<header class="header header-booking">'), `GET ${PAGES[i]} header lacks .header-booking`);
  });
  const [home, shop, custom, subs] = bodies;
  // The homepage's only /consultation links are the header and the menu; its choice goes straight to the booking page (#38).
  assert.equal(home.split('href="/consultation"').length - 1, 2, 'GET / links to /consultation outside the nav');
  const line = at(shop, `<p class="hint"${LINE}`, 'GET /catalog');
  assert.ok(at(shop, '<div class="shop-filters">', 'GET /catalog') < line, 'GET /catalog: line above the filters');
  assert.ok(line < at(shop, '<div class="empty-state-card">', 'GET /catalog'), 'GET /catalog: line under the grid');
  at(custom, '<p class="co-form-sub">Custom orders have different turnaround times based on how detailed the design is. We will confirm your ship date by email.</p>\n'
    + `            <p class="co-form-sub"${LINE}`, 'GET /custom-order');
  const apply = subs.match(/<div class="subs-info" id="how-to-apply">([\s\S]*?)<div class="subs-info" id="shipping">/)![1];
  assert.ok(apply.trimEnd().endsWith(`<p class="subs-info-note"${LINE}\n            </div>`), 'GET /subscriptions: line not at the end of How to Apply');
});

// Bug: with no usable booking page the menu or a page would still send shoppers to a 404.
test('with CONSULTATION_URL empty or not Calendly, no page has the menu entry or a link to /consultation', async () => {
  for (const url of ['', 'https://example.com/book']) {
    (await signedInPages(PAGES, url)).forEach((body, i) => {
      assert.ok(!body.includes('/consultation'), `GET ${PAGES[i]} with CONSULTATION_URL=${JSON.stringify(url)} links to /consultation`);
      assert.ok(!body.includes('Free Consultation'), `GET ${PAGES[i]} with CONSULTATION_URL=${JSON.stringify(url)} has the menu entry`);
      // .header-booking here would hide the four links between 980px and 1240px, where they fit.
      assert.ok(body.includes('<header class="header">'), `GET ${PAGES[i]} with CONSULTATION_URL=${JSON.stringify(url)} header has .header-booking`);
    });
  }
});
