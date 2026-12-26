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
import { memoryDb } from './helpers/memory-db.ts';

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
const DB = memoryDb();
const ENV = {
  CACHE: { get: async (k: string) => KV[k] ?? null, put: async () => {} },
  // The bag and checkout pages read the bag's gift details from D1 (#25).
  DB: DB.db,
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

// #51: catches the bag giving no timing, a made-to-order set (no ready_sets row) the ready timing,
// or the bag not reading the Ready to ship switch once the studio turns it on.
test('bag page Standard timing follows the set\'s Ready to ship switch', async () => {
  const timing = async () => (await (await get('/', 'text/html')).text())
    .match(/<span>Standard shipping<\/span><span>\$5\.99<\/span><\/div>\s*<p class="cart-side-hint" data-ship-timing>([^<]*)<\/p>/)?.[1];
  assert.equal(await timing(), 'Ships in 3 to 5 business days, then delivered in 3 to 7 business days.');
  DB.sql.prepare(`INSERT INTO ready_sets (item_id, ready, updated_at) VALUES ('I1', 1, 0)`).run();
  try {
    assert.equal(await timing(), 'Ships in 2 to 3 business days, then delivered in 3 to 7 business days.');
  } finally {
    DB.sql.prepare(`DELETE FROM ready_sets`).run();
  }
});

// Issue #9: catches the bag page's hand-written note and guest checkout note printing an em dash.
test('bag page with one item has no em dash', async () => {
  const page = await (await get('/', 'text/html')).text();
  assert.match(page, /hand-written\. It's just how we do\./, 'GET /cart note');
  assert.ok(!page.includes('—'), 'GET /cart has an em dash');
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
  // Stub only the drawer elements the real layout renders (bag page HTML), so dropping
  // the drawer's shipping row from src/views/layout.tsx fails this test (review of #7, F1).
  const page = await (await get('/', 'text/html')).text();
  assert.match(page, /<span>Standard shipping<\/span><span data-drawer-shipping>/);
  const stubs: Record<string, ReturnType<typeof el>> = {
    '[data-drawer]': el(), '[data-drawer-scrim]': el(), '[data-drawer-body]': el(), '[data-drawer-foot]': el(),
    '[data-drawer-subtotal]': el(rendered), '[data-drawer-warning]': el(), '[data-drawer-checkout]': el(),
    '[data-drawer-shipping]': el(),
  };
  const els = Object.fromEntries(Object.entries(stubs).filter(([sel]) => new RegExp(`\\s${sel.slice(1, -1)}[\\s>=]`).test(page)));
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

// Review of #7, F2: the checkout page's shipping cards and public/js/checkout.js took
// their prices from their own copies ($5.99/$14.99 text and `{ standard: 599, rush: 1499 }`),
// so a change to SHIPPING_*_CENTS in src/lib/checkout.ts left them showing the old price.
// The route is bundled with the shared values swapped to 700/2000 cents, prices unlike the
// old typed $5.99/$14.99, so a card that types its price fails here. Its own build: the
// bag tests above need the real 599.
test('checkout page shipping cards show and carry the shared SHIPPING_*_CENTS prices', async () => {
  const swaps: Record<string, string> = {
    'export const SHIPPING_STANDARD_CENTS = 599;': 'export const SHIPPING_STANDARD_CENTS = 700;',
    'export const SHIPPING_RUSH_CENTS = 1499;': 'export const SHIPPING_RUSH_CENTS = 2000;',
  };
  const out = await build({
    entryPoints: ['src/routes/checkout.tsx'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent',
    plugins: [{
      name: 'swap-shipping-cents',
      setup(b) {
        b.onLoad({ filter: /src[\\/]lib[\\/]checkout\.ts$/ }, ({ path }) => {
          let contents = readFileSync(path, 'utf8');
          for (const [from, to] of Object.entries(swaps)) {
            assert.ok(contents.includes(from), `src/lib/checkout.ts no longer has: ${from}`);
            contents = contents.replace(from, to);
          }
          return { contents, loader: 'ts' };
        });
      },
    }],
  });
  const checkoutApp = (await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`)).default as App;
  const res = await checkoutApp.request(
    '/?mode=guest', { headers: { Cookie: `__Host-cart=${CART_ID}`, Accept: 'text/html' } }, ENV, CTX,
  );
  assert.equal(res.status, 200);
  const page = await res.text();
  // #51: the bag's one set has no ready_sets row, so each card carries the made-to-order timing
  // from src/lib/shipping-timing.ts, not the old "Ships next business day".
  for (const [method, cents, label, timing] of [
    ['standard', 700, '$7.00', 'Ships in 3 to 5 business days, then delivered in 3 to 7 business days.'],
    ['rush', 2000, '$20.00', 'We make yours first. Ships in 1 to 2 business days, priority delivery.'],
  ] as const) {
    const card = page.match(new RegExp(`<div class="co-ship-card[^"]*" data-ship-choose="${method}"[^>]*>[\\s\\S]*?</div>`))?.[0] ?? '';
    assert.match(card, new RegExp(`data-ship-cents="${cents}"`), `${method} card: ${card}`);
    assert.ok(card.includes(`<p class="co-ship-price">${label}</p>`), `${method} card: ${card}`);
    assert.ok(card.includes(`<p class="co-ship-desc">${timing}</p>`), `${method} card: ${card}`);
  }
});

test('checkout.js redraws shipping and total from the cards\' data-ship-cents, not its own copy', () => {
  const pane = { ...el(), dataset: { stepPane: '1' } };
  const card = (method: string, cents: string) => ({ ...el(), dataset: { shipChoose: method, shipCents: cents } });
  // Prices unlike the old built-in 599/1499, so the old copy shows a wrong total here.
  const cards = [card('standard', '700'), card('rush', '2000')];
  const side = { ...el(), dataset: { sideSubtotal: '2999' } };
  const els: Record<string, ReturnType<typeof el>> = {
    '[data-side-subtotal]': side, '[data-side-shipping]': el(), '[data-side-total]': el(), '[data-pay-btn]': el(),
  };
  const all: Record<string, unknown[]> = { '[data-step-pane]': [pane], '[data-ship-choose]': cards };
  const document = {
    querySelector: (s: string) => els[s] ?? null,
    querySelectorAll: (s: string) => all[s] ?? [],
  };
  runInNewContext(readFileSync(new URL('../public/js/checkout.js', import.meta.url), 'utf8'), {
    document, window: { scrollTo() {} },
  });
  assert.equal(els['[data-side-shipping]'].textContent, '$7.00');
  assert.equal(els['[data-side-total]'].textContent, '$36.99');
  cards[1].listeners.click({});
  assert.equal(els['[data-side-shipping]'].textContent, '$20.00');
  assert.equal(els['[data-side-total]'].textContent, '$49.99');
  assert.equal(els['[data-pay-btn]'].textContent, 'Pay $49.99 on Square →');
});
