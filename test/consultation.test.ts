// The free consultation page (#35 slice 1, src/routes/consultation.tsx) and its gate,
// consultationUrl (src/lib/consultation.ts): only an https://calendly.com/ CONSULTATION_URL
// shows the page and its sitemap entry. Runs through the Worker over the in-memory D1.
// Imports the loader hooks first, so it also runs alone with `node --test`.
import '../scripts/ts-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryDb } from './helpers/memory-db.ts';
import { memoryKv } from './helpers/memory-kv.ts';
import { consultationUrl } from '../src/lib/consultation.ts';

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
