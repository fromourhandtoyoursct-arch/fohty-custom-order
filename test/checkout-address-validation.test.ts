// Issue #9 slice 2: the checkout address step showed no red border and no message when
// Continue was pressed with empty fields (public/js/checkout.js only called the browser's
// reportValidity), and the checkout pages printed em dashes, which the brand rules forbid.
// The .tsx route uses extensionless imports Node cannot load, so it is bundled once with
// esbuild (as test/cart-shipping.test.ts does) and driven with app.request().
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';
import { Hono } from 'hono';
import { memoryDb } from './helpers/memory-db.ts';

type App = { request: (path: string, init: RequestInit, env: object, ctx: object) => Promise<Response> };
let checkoutApp: App;
let signedInApp: App;

const CART_ID = 'cartid_0123456789abcdef';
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
  // The checkout pages read the bag's gift details from D1 (#25).
  DB: memoryDb().db,
  EMAIL_FROM_NAME: 'Fothy', SITE_ORIGIN: 'https://example.test',
};
const CTX = { waitUntil: () => {}, passThroughOnException: () => {} };

before(async () => {
  const out = await build({
    entryPoints: ['src/routes/checkout.tsx'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent',
  });
  checkoutApp = (await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`)).default as App;
  // The "Use your account" page renders only for a signed-in user: set user_id as the auth middleware does.
  const parent = new Hono<{ Variables: { user_id: string } }>();
  parent.use(async (c, next) => { c.set('user_id', 'u1'); await next(); });
  parent.route('/', checkoutApp as unknown as Hono);
  signedInApp = parent as unknown as App;
});

function page(app: App, path: string) {
  return app.request(path, { headers: { Cookie: `__Host-cart=${CART_ID}`, Accept: 'text/html' } }, ENV, CTX)
    .then(async (r) => { assert.equal(r.status, 200, path); return r.text(); });
}

test('checkout pages (chooser, guest with email error, sign-in, signed-in review) print no em dash', async () => {
  const pages = {
    chooser: await page(checkoutApp, '/'),
    guestWithError: await page(checkoutApp, '/?mode=guest&error=email_invalid&field=email'),
    signin: await page(checkoutApp, '/?mode=signin'),
    signedInReview: await page(signedInApp, '/?mode=signin'),
  };
  // Only the route's own <main>: the shared layout's bag drawer placeholders are another slice of #9.
  for (const [name, full] of Object.entries(pages)) {
    const html = full.slice(full.indexOf('<main>'), full.indexOf('</main>'));
    assert.ok(html.length > 100, `${name} page has no <main>`);
    const at = html.indexOf('—');
    assert.equal(at, -1, `${name} page has an em dash: ${html.slice(Math.max(0, at - 80), at + 40)}`);
  }
});

test('each required checkout field names a hidden inline message under it', async () => {
  const html = await page(checkoutApp, '/?mode=guest');
  const required = [...html.matchAll(/<input id="(co-[a-z]+)" name="([a-z_]+)"[^>]*\brequired\b[^>]*>/g)];
  assert.deepEqual(required.map((m) => m[2]), ['email', 'first_name', 'last_name', 'address', 'city', 'state', 'zip']);
  for (const [tag, id] of required) {
    assert.match(tag, new RegExp(`aria-describedby="${id}-err"`), `${id} names no message: ${tag}`);
    assert.match(html, new RegExp(`<p class="co-inline-error" id="${id}-err" hidden>[^<]+</p>`), `no message for ${id}`);
  }
});

/** A stub input or message element with a real class list and attributes. */
function el(props: Record<string, unknown> = {}) {
  const classes = new Set<string>();
  const attrs: Record<string, string> = {};
  const listeners: Record<string, (e?: unknown) => void> = {};
  return {
    hidden: true, value: '', dataset: {} as Record<string, string>, listeners, attrs, focused: false,
    classList: {
      add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c),
      contains: (c: string) => classes.has(c),
      toggle: (c: string, on?: boolean) => { if (on ?? !classes.has(c)) classes.add(c); else classes.delete(c); },
    },
    getAttribute: (k: string) => attrs[k] ?? null,
    setAttribute: (k: string, v: string) => { attrs[k] = v; },
    removeAttribute: (k: string) => { delete attrs[k]; },
    addEventListener(t: string, fn: (e?: unknown) => void) { listeners[t] = fn; },
    checkValidity() { return String(this.value) !== '' && (props.pattern ? (props.pattern as RegExp).test(String(this.value)) : true); },
    reportValidity() { return this.checkValidity(); },
    focus() { this.focused = true; },
    closest: (_s: string) => null as unknown,
    querySelectorAll: (_s: string) => [] as unknown[],
    ...props,
  };
}

test('Continue on an empty address step marks each empty field red with its message, stays put, no scroll', () => {
  const names = ['first', 'last', 'addr', 'city', 'state', 'zip'];
  const inputs = Object.fromEntries(names.map((n) => [n, el(n === 'state' ? { pattern: /^[A-Za-z]{2}$/ } : {})]));
  const msgs = Object.fromEntries(names.map((n) => [`co-${n}-err`, el()]));
  for (const n of names) inputs[n].attrs['aria-describedby'] = `co-${n}-err`;
  inputs.first.value = 'Ana';
  inputs.state.value = 'C';
  const pane2 = el({ dataset: { stepPane: '2' }, hidden: false, querySelectorAll: () => Object.values(inputs) });
  const pane3 = el({ dataset: { stepPane: '3' } });
  const next = el({ dataset: { stepNext: '3' }, closest: (s: string) => (s === 'form' ? {} : pane2) });
  let scrolled = 0;
  const document = {
    querySelector: () => null,
    querySelectorAll: (s: string) => ({
      '[data-step-pane]': [pane2, pane3], '[data-step-next]': [next],
      '[data-step-pane] input[required]': Object.values(inputs),
    } as Record<string, unknown[]>)[s] ?? [],
    getElementById: (id: string) => msgs[id] ?? null,
  };
  runInNewContext(readFileSync(new URL('../public/js/checkout.js', import.meta.url), 'utf8'), {
    document, window: { scrollTo() { scrolled++; } },
  });

  next.listeners.click();
  const red = names.filter((n) => inputs[n].classList.contains('co-err'));
  const shown = names.filter((n) => !msgs[`co-${n}-err`].hidden);
  assert.deepEqual(red, ['last', 'addr', 'city', 'state', 'zip'], 'red borders');
  assert.deepEqual(shown, red, 'messages under the red fields');
  assert.equal(inputs.last.attrs['aria-invalid'], 'true');
  assert.equal(inputs.last.focused, true, 'first bad field focused');
  assert.equal(pane2.hidden, false, 'still on the address step');
  assert.equal(scrolled, 0, 'no scroll to top');

  // Typing in a marked field clears its border and message.
  inputs.last.value = 'Lee';
  inputs.last.listeners.input();
  assert.equal(inputs.last.classList.contains('co-err'), false);
  assert.equal(msgs['co-last-err'].hidden, true);

  for (const n of names) inputs[n].value = n === 'state' ? 'CA' : 'x';
  next.listeners.click();
  assert.deepEqual(names.filter((n) => inputs[n].classList.contains('co-err')), []);
  assert.equal(pane3.hidden, false, 'filled step moves on to shipping');
});

// Issue #15: the "We couldn't continue" banner from ?error=email_invalid stayed over the
// address, shipping and payment steps after the email was fixed, as the steps switch
// without a reload. Runs public/js/checkout.js on a guest page that came back with the error.
function guestWithEmailError() {
  const email = el({ value: 'ana@example.com', removeEventListener() {} });
  const banner = el({ hidden: false, dataset: { errorField: 'email', initialStep: '1' } });
  const pane1 = el({ dataset: { stepPane: '1' }, hidden: false, querySelectorAll: () => [email] });
  const pane2 = el({ dataset: { stepPane: '2' } });
  const next = el({ dataset: { stepNext: '2' }, closest: (s: string) => (s === 'form' ? {} : pane1) });
  const prev = el({ dataset: { stepPrev: '1' } });
  const urls: string[] = [];
  const document = {
    querySelector: (s: string) => ({ '[data-co-error-banner]': banner, 'input[name="email"]': email } as Record<string, unknown>)[s] ?? null,
    querySelectorAll: (s: string) => ({
      '[data-step-pane]': [pane1, pane2], '[data-step-next]': [next], '[data-step-prev]': [prev],
      '[data-step-pane] input[required]': [email],
    } as Record<string, unknown[]>)[s] ?? [],
    getElementById: () => null,
  };
  runInNewContext(readFileSync(new URL('../public/js/checkout.js', import.meta.url), 'utf8'), {
    document, URL,
    window: {
      scrollTo() {},
      location: { href: 'https://example.test/checkout?mode=guest&error=email_invalid&field=email' },
      history: { state: null, replaceState: (_s: unknown, _t: string, u: string) => { urls.push(u); } },
    },
  });
  return { email, banner, pane2, next, prev, urls };
}

test('error banner (#15): stays when going back, hides and leaves the URL on Continue to the address step', () => {
  const { banner, pane2, next, prev, urls } = guestWithEmailError();
  assert.equal(banner.hidden, false, 'banner shown on the contact step');
  prev.listeners.click();
  assert.equal(banner.hidden, false, 'back to contact with no change keeps the banner');
  assert.deepEqual(urls, [], 'URL untouched while the banner stays');
  next.listeners.click();
  assert.equal(pane2.hidden, false, 'moved on to the address step');
  assert.equal(banner.hidden, true, 'stale banner hidden on the address step');
  assert.deepEqual(urls, ['/checkout?mode=guest'], 'error and field dropped so a reload shows no banner');
});

test('error banner (#15): editing the flagged email hides it', () => {
  const { email, banner, urls } = guestWithEmailError();
  email.value = 'ana@gmail.com';
  email.listeners.input();
  assert.equal(banner.hidden, true, 'banner hidden once the email changes');
  assert.equal(email.classList.contains('co-err'), false);
  assert.deepEqual(urls, ['/checkout?mode=guest']);
});
