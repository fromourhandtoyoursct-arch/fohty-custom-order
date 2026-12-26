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
import '../scripts/ts-hooks.mjs';
import { memoryDb } from './helpers/memory-db.ts';
import { signedIn } from './helpers/signed-in.ts';
import { runPageScript } from './helpers/page-script.ts';

// Imported after the hooks: a static import would resolve checkout.ts's extensionless imports first.
const { SHIPPING_RUSH_CENTS } = await import('../src/lib/checkout.ts');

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

test('checkout pages (chooser, guest with email error, sign-in, signed-in steps) print no em dash', async () => {
  const pages = {
    chooser: await page(checkoutApp, '/'),
    guestWithError: await page(checkoutApp, '/?mode=guest&error=email_invalid&field=email'),
    signin: await page(checkoutApp, '/?mode=signin'),
    signedInSteps: await page(signedInApp, '/?mode=signin'),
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

/** The guest page's #us-states data tag, as the page script reads it with getElementById. */
function stateLookup(html: string) {
  const m = html.match(/<script type="application\/json" id="us-states">([^<]*)<\/script>/);
  assert.ok(m, 'no #us-states on the guest checkout page');
  return { textContent: m[1] };
}

// #45 D2 also: the State box is read by the page's own state lookup, not a 2-letter pattern, so
// "Conn" is refused and "connecticut " goes on as CT (the old box cut "Connecticut" to "Co").
test('Continue on an empty address step marks each empty field red with its message, stays put, no scroll', async () => {
  const lookup = stateLookup(await page(checkoutApp, '/?mode=guest'));
  const names = ['first', 'last', 'addr', 'city', 'state', 'zip'];
  const inputs = Object.fromEntries(names.map((n) => [n, el(n === 'state' ? { name: 'state' } : {})]));
  const msgs = Object.fromEntries(names.map((n) => [`co-${n}-err`, el()]));
  for (const n of names) inputs[n].attrs['aria-describedby'] = `co-${n}-err`;
  inputs.first.value = 'Ana';
  inputs.state.value = 'Conn';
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
    getElementById: (id: string) => (id === 'us-states' ? lookup : msgs[id] ?? null),
  };
  runPageScript(readFileSync(new URL('../public/js/checkout.js', import.meta.url), 'utf8'), {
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

  assert.equal(inputs.state.value, 'Conn', 'a refused state is left as typed');

  for (const n of names) inputs[n].value = n === 'state' ? 'connecticut ' : 'x';
  next.listeners.click();
  assert.deepEqual(names.filter((n) => inputs[n].classList.contains('co-err')), []);
  assert.equal(inputs.state.value, 'CT', 'the code goes in the State box');
  assert.equal(pane3.hidden, false, 'filled step moves on to shipping');
});

// Catches (#45 D2): the State box's maxlength 2 cutting "Connecticut" to "Co" (Colorado) before
// any script runs, its 2-letter pattern refusing a full name, or the old "2-letter state" message.
test('guest page State box takes a full name and names the state message', async () => {
  const html = await page(checkoutApp, '/?mode=guest');
  const box = html.match(/<input id="co-state"[^>]*>/)?.[0] ?? '';
  assert.match(box, /\bmaxlength="40"/, box);
  assert.doesNotMatch(box, /minlength|pattern=/, box);
  assert.ok(html.includes('<p class="co-inline-error" id="co-state-err" hidden>Please enter your state, like CT or Connecticut.</p>'));
});

/** Square's catalog object for the bag's one set (V1, $29.99). */
const SET = {
  object: {
    id: 'V1', type: 'ITEM_VARIATION', present_at_all_locations: true,
    item_variation_data: { item_id: 'I1', name: 'Medium', pricing_type: 'FIXED_PRICING', price_money: { amount: 2999, currency: 'USD' } },
  },
  related_objects: [{ id: 'I1', type: 'ITEM', item_data: { name: 'Ruby Set' } }],
};

/**
 * POSTs the guest checkout form with `state`, with Square's payment link call stubbed; returns the response and Square's bodies.
 * `fields` replaces form fields, `app` and `db` post as another buyer (signed in) over a given D1.
 */
async function postGuest(state: string, fields: Record<string, string> = {}, app: App = checkoutApp, db = memoryDb().db) {
  const bodies: Record<string, any>[] = [];
  const realFetch = globalThis.fetch;
  const realLog = console.log;
  console.log = () => {};
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    // Checkout re-reads the bag's set from Square (hydrateCartForCheckout), as in test/account-required.test.ts.
    if (new URL(url).pathname === '/v2/catalog/object/V1') return Response.json(SET);
    bodies.push(JSON.parse(String(init.body)));
    return Response.json({ payment_link: { id: 'PL1', url: 'https://square.link/u/PL1', order_id: 'ORD1', created_at: 'now' } });
  }) as typeof fetch;
  try {
    const body = new URLSearchParams({
      mode: 'guest', email: 'ana@gmail.com', first_name: 'Ana', last_name: 'B', address: '12 Elm St', city: 'Hartford', state, zip: '06103', shipping_method: 'standard',
      ...fields,
    });
    const env = { ...ENV, DB: db, SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't', SQUARE_LOCATION_ID: 'L1', SQUARE_CT_TAX_ID: 'TAX-CT' };
    const res = await app.request('/', {
      method: 'POST', body, headers: { Cookie: `__Host-cart=${CART_ID}`, 'content-type': 'application/x-www-form-urlencoded' },
    }, env, CTX);
    return { res, bodies };
  } finally {
    globalThis.fetch = realFetch;
    console.log = realLog;
  }
}

// Catches (#45 D2): the server cutting "Connecticut" to "CO" or sending a typed "Conn" or "XX" to Square.
test('POST /checkout: "Conn" and "XX" go back to the address step with the state error, no Square call', async () => {
  for (const state of ['Conn', 'XX']) {
    const { res, bodies } = await postGuest(state);
    assert.equal(res.headers.get('location'), '/checkout?mode=guest&error=state_invalid&field=state', state);
    assert.equal(bodies.length, 0, `${state} reached Square`);
  }
  const html = await page(checkoutApp, '/?mode=guest&error=state_invalid&field=state');
  assert.match(html, /data-error-field="state" data-initial-step="2">\s*<strong>We couldn't continue\.<\/strong> Please enter your state, like CT or Connecticut\./);
});

// Catches (#45 D2): a full name with a trailing space refused, or sent cut to "CO".
test('POST /checkout: "connecticut " reaches Square as CT', async () => {
  const { res, bodies } = await postGuest('connecticut ');
  assert.equal(res.headers.get('location'), 'https://square.link/u/PL1');
  assert.equal(bodies[0].pre_populated_data.buyer_address.administrative_district_level_1, 'CT');
});

// Catches (#50 D4): "Use your account" skipping straight to a Pay button with no Contact, Address
// or Shipping step, so a signed-in buyer could give no state and could not pick Rush.
test('signed-in checkout shows the four steps with the account email fixed and Rush on offer', async () => {
  const html = await page(signedIn(checkoutApp, 7, 'ana@gmail.com'), '/?mode=signin');
  assert.match(html, /<span class="eyebrow">Checkout · Signed in<\/span>/);
  for (const label of ['1 · Contact', '2 · Address', '3 · Shipping', '4 · Payment']) assert.ok(html.includes(label), label);
  assert.match(html, /<input type="hidden" name="mode" value="signin">/);
  assert.match(html, /<input id="co-email" name="email" type="email" required readonly[^>]*value="ana@gmail.com"/);
  assert.match(html, /<input id="co-state" name="state" required/);
  assert.match(html, /data-ship-choose="rush"/);
  assert.doesNotMatch(html, /Already have an account\?/);
});

// Catches (#50 D4): a signed-in post sending no address (so no state for the tax helper) or only
// Standard shipping, a typed email replacing the account's, or the attempt losing its user_id.
test('POST /checkout signed in: address with state, Rush and the account email reach Square, user_id saved', async () => {
  const { sql, db } = memoryDb();
  // A linked Square customer, so checkout makes no customer call to Square.
  const userId = Number(sql.prepare(`INSERT INTO users (email, square_customer_id) VALUES (?, ?)`).run('ana@gmail.com', 'C1').lastInsertRowid);
  const app = signedIn(checkoutApp, userId, 'ana@gmail.com');
  const { res, bodies } = await postGuest('Connecticut', { mode: 'signin', email: 'other@gmail.com', shipping_method: 'rush' }, app, db);
  assert.equal(res.headers.get('location'), 'https://square.link/u/PL1');
  const body = bodies[0];
  assert.deepEqual(body.pre_populated_data, {
    buyer_email: 'ana@gmail.com',
    buyer_address: { first_name: 'Ana', last_name: 'B', address_line_1: '12 Elm St', locality: 'Hartford', administrative_district_level_1: 'CT', postal_code: '06103', country: 'US' },
  });
  const ship = body.order.line_items.at(-1);
  assert.deepEqual([ship.name, ship.base_price_money.amount], ['Rush Shipping', SHIPPING_RUSH_CENTS]);
  assert.equal(body.order.metadata.fothy_shipping_method, 'rush');
  // #50: the signed-in buyer's typed state reaches the tax helper, so a CT order carries the CT tax.
  assert.deepEqual(body.order.taxes, [{ catalog_object_id: 'TAX-CT', scope: 'ORDER' }]);
  assert.deepEqual(body.order.pricing_options, { auto_apply_taxes: false });
  const attempt = sql.prepare(`SELECT user_id FROM checkout_attempts`).all();
  assert.deepEqual(attempt.map((r) => r.user_id), [userId]);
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
