// Issue #7: the bag page and the bag drawer show the shipping checkout charges
// (Standard $5.99) and no free-shipping offer. Before the fix the bag showed $6.00 and
// "Add $X for free shipping" (free over $60), and the drawer showed the same hint.
// The .tsx route uses extensionless imports Node cannot load, so it is bundled once
// with esbuild (as test/turnstile-routes.test.ts does) and driven with app.request().
// The drawer runs the real public/js/site.js against a stub document, fed the route's
// own /cart/contents JSON.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';

type App = { request: (path: string, init: RequestInit, env: object, ctx: object) => Promise<Response> };
let cartApp: App;

const CART_ID = 'cartid_0123456789abcdef';
/** One $29.99 item in the catalog cache and in the bag, in the shapes readCache and loadCart accept. */
const KV: Record<string, unknown> = {
  'catalog:current': {
    schemaVersion: 2, version: 1, fetchedAt: Date.now(), categories: [], imageById: {},
    items: [{
      id: 'I1', name: 'Ruby Set', imageIds: [], categoryIds: [], isArchived: false, updatedAt: '', ecomVisible: true,
      variations: [{ id: 'V1', itemId: 'I1', name: 'Medium', priceCents: 2999, currency: 'USD', ordinal: 0 }],
    }],
  },
  [`cart:${CART_ID}`]: { id: CART_ID, version: 1, created_at: 0, updated_at: 0, items: [{ variation_id: 'V1', qty: 1, added_at: 0 }] },
};
const ENV = {
  CACHE: { get: async (k: string) => KV[k] ?? null, put: async () => {} },
  EMAIL_FROM_NAME: 'Fothy', SITE_ORIGIN: 'https://example.test',
};
const CTX = { waitUntil: () => {}, passThroughOnException: () => {} };

before(async () => {
  const out = await build({
    entryPoints: ['src/routes/cart.tsx'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent',
  });
  cartApp = (await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`)).default as App;
});

function get(path: string, accept: string) {
  return cartApp.request(path, { headers: { Cookie: `__Host-cart=${CART_ID}`, Accept: accept } }, ENV, CTX);
}

test('bag page with one $29.99 item shows Standard shipping $5.99, Total $35.98, no free-shipping offer', async () => {
  const res = await get('/', 'text/html');
  assert.equal(res.status, 200);
  const page = await res.text();
  assert.match(page, /<span>Standard shipping<\/span><span>\$5\.99<\/span>/);
  assert.match(page, /<span>Total<\/span><span>\$35\.98<\/span>/);
  assert.doesNotMatch(page, /free shipping/i);
});

/** A stub element; `onText` fires when the script sets its textContent. */
function el(onText?: (t: string) => void) {
  let text = '';
  const listeners: Record<string, (e: unknown) => unknown> = {};
  return {
    hidden: true, disabled: false, innerHTML: '', dataset: {}, style: {}, listeners,
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {}, removeAttribute() {},
    addEventListener(t: string, fn: (e: unknown) => unknown) { listeners[t] = fn; },
    get textContent() { return text; },
    set textContent(t: string) { text = t; onText?.(t); },
  };
}

test('bag drawer with one $29.99 item shows Standard shipping $5.99 and no free-shipping hint', async () => {
  const contents = await (await get('/contents', 'application/json')).json();
  // Barrier: renderCart sets the subtotal first, then the rest of the foot in the same
  // synchronous call, so once the await on it resumes the drawer is fully rendered.
  let rendered!: (t: string) => void;
  const subtotalShown = new Promise<string>((r) => { rendered = r; });
  const els: Record<string, ReturnType<typeof el>> = {
    '[data-drawer]': el(), '[data-drawer-scrim]': el(), '[data-drawer-body]': el(), '[data-drawer-foot]': el(),
    '[data-drawer-subtotal]': el(rendered), '[data-drawer-warning]': el(), '[data-drawer-checkout]': el(),
    '[data-drawer-shipping]': el(),
  };
  const openBtn = el();
  const document = {
    body: { style: {} },
    querySelector: (s: string) => els[s] ?? null,
    querySelectorAll: (s: string) => (s === '[data-cart-open]' ? [openBtn] : []),
    addEventListener() {},
  };
  const fetch = async (url: string) => {
    assert.equal(url, '/cart/contents');
    return { ok: true, json: async () => contents };
  };
  runInNewContext(readFileSync(new URL('../public/js/site.js', import.meta.url), 'utf8'), {
    document, fetch, requestAnimationFrame: () => {}, setTimeout: () => 0, clearTimeout: () => {}, window: {},
  });
  openBtn.listeners.click({ preventDefault() {} });
  assert.equal(await subtotalShown, '$29.99');
  assert.equal(els['[data-drawer-shipping]'].textContent, '$5.99');
  const drawerText = Object.values(els).map((e) => `${e.textContent} ${e.innerHTML}`).join(' ');
  assert.doesNotMatch(drawerText, /free shipping/i);
});
