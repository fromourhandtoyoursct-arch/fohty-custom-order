// The nail size question on /custom-order (#40): the form shows it, the submit saves the sizes
// on the order and on the account, and the studio email and /admin/orders show them. Also each
// finger's color (#43): kept as #RRGGBB for "No, I want variety", shown with a swatch to the studio. Also
// Step 1's required ship-to State (#50): saved as its 2-letter code and shown to the studio. The .tsx
// routes use extensionless imports Node cannot load, so they are bundled once with esbuild and
// driven with app.request(), over the in-memory D1 (real migrations), as test/order-photos.test.ts does.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { build } from 'esbuild';
import { Hono } from 'hono';
import { STUDIO_EMAIL } from '../src/lib/admin.ts';
import { FINGERS, QUICK_PICKS, fingerColor, readBrief } from '../src/lib/custom-orders.ts';
import { addUser, memoryDb } from './helpers/memory-db.ts';
import { signedIn } from './helpers/signed-in.ts';

type App = { request: (path: string, init: RequestInit, env: object, ctx: object) => Promise<Response> };
let customOrder: App;
let admin: Parameters<Hono['route']>[1];

const RESEND = 'https://api.resend.com/emails';
const BUYER = 'ana@example.test'; // signedIn's default account, user id 1
let emails: { to: string[]; html: string }[] = [];
const realFetch = globalThis.fetch;
const realWarn = console.warn;

before(async () => {
  const out = await build({
    entryPoints: ['src/routes/custom-order.tsx', 'src/routes/admin.tsx'],
    bundle: true, format: 'esm', platform: 'node', write: false, outdir: 'out', logLevel: 'silent',
  });
  const load = async (name: string) => {
    const file = out.outputFiles.find((f) => f.path.endsWith(`${name}.js`));
    assert.ok(file, `no bundle for ${name}`);
    return (await import(`data:text/javascript;base64,${Buffer.from(file.text).toString('base64')}`)).default;
  };
  customOrder = signedIn(await load('custom-order'));
  admin = await load('admin');
  console.warn = () => {};
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input instanceof Request ? input.url : input) === RESEND) {
      emails.push(JSON.parse(String(init?.body)));
      return Response.json({ id: 'e1' });
    }
    return new Response('not stubbed', { status: 404 });
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
  console.warn = realWarn;
});

function mailTo(to: string): string {
  const m = emails.find((e) => e.to.includes(to));
  assert.ok(m, `no email to ${to}`);
  return m.html;
}

function env(db: D1Database) {
  const kv = { get: async () => null, put: async () => undefined, delete: async () => undefined };
  return {
    DB: db, CACHE: kv, SESSIONS: kv, SITE_ORIGIN: 'https://example.test',
    EMAIL_FROM: 'noreply@example.test', EMAIL_FROM_NAME: 'Test', RESEND_API_KEY: 'k',
  };
}

async function call(app: App, path: string, init: RequestInit, e: object) {
  emails = [];
  const pending: Promise<unknown>[] = [];
  const res = await app.request(path, init, e, { waitUntil: (p: Promise<unknown>) => pending.push(p), passThroughOnException() {} });
  await Promise.all(pending);
  return res;
}

/** Posts the form as the page sends it, with the given extra fields. */
function submit(app: App, db: D1Database, fields: Record<string, string>) {
  const body = new FormData();
  for (const [k, v] of Object.entries({ firstName: 'Ana', email: BUYER, state: 'CT', length: 'Short', ...fields })) body.append(k, v);
  return call(app, '/submit', { method: 'POST', body }, env(db));
}

function setup() {
  const { sql, db } = memoryDb();
  const user = addUser(sql, BUYER);
  const studio = addUser(sql, STUDIO_EMAIL);
  return { sql, db, user, studio };
}

const savedSizes = (sql: DatabaseSync, id: number) =>
  (sql.prepare(`SELECT nail_sizes FROM users WHERE id = ?`).get(id) as { nail_sizes: string | null }).nail_sizes;
const briefSizes = (sql: DatabaseSync) =>
  (sql.prepare(`SELECT brief_json FROM custom_orders ORDER BY rowid DESC LIMIT 1`).get() as { brief_json: string }).brief_json;

/** The /admin/orders page as the studio sees it. */
async function adminPage(db: D1Database, studio: number): Promise<string> {
  const app = new Hono<{ Variables: { user_id?: number } }>();
  app.use('*', async (c, next) => { c.set('user_id', studio); await next(); });
  app.route('/admin', admin);
  return (await call(app as unknown as App, '/admin/orders', {}, env(db))).text();
}

// Catches: the question missing from step 2, out of place, "Send me all 24" not chosen at first, or the
// size box shown before "I know my sizes" is picked.
test('GET /custom-order has the size question in step 2 with "Send me all 24" checked', async () => {
  const page = await (await call(customOrder, '/', {}, env(setup().db))).text();
  const step2 = page.slice(page.indexOf('data-co-pane="2"'), page.indexOf('data-co-pane="3"'));
  const at = (s: string) => { const i = step2.indexOf(s); assert.ok(i >= 0, `step 2 has ${s}`); return i; };
  assert.ok(at('Nail Length') < at('Do you know your nail sizes?') && at('Do you know your nail sizes?') < at('How many sets?'));
  assert.match(step2, /value="all24" checked data-sz-mode><span>Send me all 24<\/span>/);
  assert.match(step2, /value="known" data-sz-mode><span>I know my sizes<\/span>/);
  assert.match(step2, /24 nails, XS through XL, so you can find your fit\./);
  assert.match(step2, /class="sz-box" data-sz-box hidden/);
  assert.match(step2, /class="sz-right" data-sz-right hidden/);
  for (const side of ['left', 'right']) {
    for (const f of ['thumb', 'pointer', 'middle', 'ring', 'pinky']) {
      assert.match(step2, new RegExp(`<select name="size_${side}_${f}">\\s*<option value="">Select</option>\\s*<option>XS</option><option>S</option><option>M</option><option>L</option><option>XL</option>`), `${side} ${f}`);
    }
  }
  for (const label of ['Pick a size for each finger', 'Thumb', 'Pointer', 'Middle', 'Ring', 'Pinky', 'Left hand', 'Right hand',
    'My left and right hands are different', 'We save these in your account for next time.']) at(label);
  // Catches: the page not loading the script that opens the size box (moved out of custom-order.js).
  assert.match(page, /<script src="\/js\/nail-sizes\.js" defer><\/script>/);
  // Catches: the finger section in step 3 sent open, before "No, I want variety" is picked (#43).
  assert.match(page, /class="co-finger-builder" data-co-finger hidden>/);
});

// Catches (#43): a finger missing its name, outline, color button or empty color field, a color sent prefilled,
// the color button shown without JavaScript (not sent `hidden`), the old hint or color placeholders, or the
// pop-up missing a part or sent open.
test('GET /custom-order has a color button and an empty color field for each finger, and the pop-up closed', async () => {
  const page = await (await call(customOrder, '/', {}, env(setup().db))).text();
  const step3 = page.slice(page.indexOf('data-co-pane="3"'), page.indexOf('data-co-pane="4"'));
  assert.match(step3, /<p class="co-hint">Pick a color for each finger, then add any design details\. Both hands will match unless you tell us otherwise\.<\/p>/);
  const placeholders = ['e.g. glitter', 'e.g. glitter accent', 'e.g. French tip', 'e.g. crystals', 'e.g. line art'];
  FINGERS.forEach(([key, label], i) => {
    assert.match(step3, new RegExp(`<div class="co-finger"><div class="co-finger-label">${label}</div><div class="co-nail" aria-hidden="true" data-cp-nail="${key}"></div>`
      + `<button type="button" class="cp-btn" data-cp-open="${key}" data-cp-name="${label.toLowerCase()}" hidden>Pick a color</button>`
      + `<input name="finger_${key}" maxlength="160" placeholder="${placeholders[i]}"><input type="hidden" name="color_${key}" value=""></div>`), key);
  });
  assert.equal(step3.match(/>Pick a color<\/button>/g)?.length, 5);
  assert.equal(step3.match(/name="color_/g)?.length, 5);
  assert.doesNotMatch(step3, /sage green|solid pink|Describe the color/);

  const pop = page.slice(page.indexOf('class="cp-scrim"'), page.indexOf('<script src="/js/custom-order.js"'));
  assert.match(pop, /class="cp-scrim" data-cp-scrim hidden>/);
  assert.match(pop, /class="cp" role="dialog" aria-modal="true" aria-labelledby="cp-title" data-cp hidden>/);
  assert.match(pop, /<h2 id="cp-title">Color for your <span data-cp-finger>thumb<\/span><\/h2><button type="button" class="cp-x" aria-label="Close" data-cp-close>/);
  assert.match(pop, /class="cp-wheel" tabindex="0"[^>]*><i data-cp-marker><\/i><\/div>/);
  assert.match(pop, /class="cp-nail" data-cp-preview><\/div><div class="cp-code" data-cp-code/);
  assert.match(pop, /<label class="cp-l" for="cp-range">Lighter or darker<\/label>\s*<input type="range" class="cp-range" id="cp-range" min="0" max="100" step="any"/);
  for (const [code, name] of QUICK_PICKS) {
    assert.match(pop, new RegExp(`<button type="button" style="background:${code}" data-cp-quick="${code}"><span class="visually-hidden">${name}</span></button>`), name);
  }
  assert.match(pop, /Colors can look a little different on each screen\. We will match yours as closely as we can\./);
  assert.match(pop, />Use on all fingers<\/button><button type="button" class="btn btn-primary btn-sm" data-cp-use>Use this color<\/button>/);
  // The math loads before the picker that reads its `coColor` global.
  assert.match(page, /<script src="\/js\/color-math\.js" defer><\/script>\s*<script src="\/js\/color-picker\.js" defer><\/script>/);
});

// Catches: saved sizes not filling the form (still "Send me all 24", empty selects, the box hidden), the
// right hand's row left hidden when the saved hands differ, or the page not loading the script that swaps them.
test('GET /custom-order with saved sizes opens on "I know my sizes" with them filled in', async () => {
  const { sql, db, user } = setup();
  sql.prepare(`UPDATE users SET nail_sizes = ? WHERE id = ?`)
    .run(JSON.stringify({ left: ['L', 'M', '', 'S', 'XS'], right: ['XL', '', '', '', ''] }), user);
  const page = await (await call(customOrder, '/', {}, env(db))).text();
  assert.ok(page.includes('<script src="/js/nail-sizes.js" defer></script>'), 'the size script is not loaded');
  const step2 = page.slice(page.indexOf('data-co-pane="2"'), page.indexOf('data-co-pane="3"'));
  assert.match(step2, /value="all24" data-sz-mode><span>Send me all 24/);
  assert.match(step2, /value="known" checked data-sz-mode><span>I know my sizes/);
  assert.match(step2, /<p class="co-hint" data-sz-all hidden>/);
  assert.match(step2, /class="sz-box" data-sz-box>/);
  assert.match(step2, /data-sz-hand>Left hand/);
  assert.match(step2, /class="sz-right" data-sz-right>/);
  assert.match(step2, /name="sizes_differ" value="1" data-sz-differ checked>/);
  const chosen = (name: string) => step2.match(new RegExp(`<select name="${name}">([\\s\\S]*?)</select>`))?.[1].match(/<option selected>(\w+)</g)?.map((o) => o.slice(17, -1)) ?? [];
  const hand = (side: string) => ['thumb', 'pointer', 'middle', 'ring', 'pinky'].map((f) => chosen(`size_${side}_${f}`).join(''));
  assert.deepEqual(hand('left'), ['L', 'M', '', 'S', 'XS']);
  assert.deepEqual(hand('right'), ['XL', '', '', '', '']);
});

// Catches: sizes not saved on the order or the account, a size outside XS to XL kept, the right hand
// kept without the checkbox, the studio email without the sizes, or the customer email showing them.
test('"I know my sizes" saves the sizes on the order and the account and the studio sees them', async () => {
  const { sql, db, user, studio } = setup();
  const other = addUser(sql, 'bea@example.test');
  const res = await submit(customOrder, db, {
    nail_sizes: 'known', size_left_thumb: 'L', size_left_pointer: 'M', size_left_middle: 'XXL', size_left_ring: 'S', size_left_pinky: '',
    size_right_thumb: 'XL',
  });
  assert.equal(res.headers.get('location'), '/custom-order/thanks');
  const sizes = { left: ['L', 'M', '', 'S', ''], right: null };
  assert.deepEqual(JSON.parse(briefSizes(sql)).nailSizes, sizes);
  assert.deepEqual(JSON.parse(String(savedSizes(sql, user))), sizes);
  assert.equal(savedSizes(sql, other), null, 'another account is untouched');
  const line = 'Thumb L, Pointer M, Middle not given, Ring S, Pinky not given';
  assert.match(mailTo(STUDIO_EMAIL), new RegExp(`Nail sizes</td><td[^>]*>${line}</td>`));
  assert.doesNotMatch(mailTo(BUYER), /Nail sizes|not given|Thumb/, 'the received email shows no sizes');
  assert.match(await adminPage(db, studio), new RegExp(`<dt>Length</dt>\\s*<dd>Short</dd>\\s*<dt>Nail sizes</dt>\\s*<dd>${line}</dd>`));
});

// Catches: the second hand dropped when the hands differ.
test('different hands save and show both rows', async () => {
  const { sql, db, user } = setup();
  await submit(customOrder, db, { nail_sizes: 'known', sizes_differ: '1', size_left_thumb: 'L', size_right_pinky: 'XS' });
  assert.deepEqual(JSON.parse(String(savedSizes(sql, user))), { left: ['L', '', '', '', ''], right: ['', '', '', '', 'XS'] });
  assert.match(mailTo(STUDIO_EMAIL), /Left hand: Thumb L, Pointer not given, Middle not given, Ring not given, Pinky not given; Right hand: Thumb not given, Pointer not given, Middle not given, Ring not given, Pinky XS/);
});

// Catches: "Send me all 24" (or "I know my sizes" with every finger empty) clearing the saved sizes,
// or shown as anything but "All 24".
test('"Send me all 24" and all fingers empty keep the saved sizes and show "All 24"', async () => {
  const { sql, db, user, studio } = setup();
  const saved = JSON.stringify({ left: ['M', 'M', 'M', 'M', 'M'], right: null });
  sql.prepare(`UPDATE users SET nail_sizes = ? WHERE id = ?`).run(saved, user);
  for (const fields of [{ nail_sizes: 'all24', size_left_thumb: 'L' }, { nail_sizes: 'known' }]) {
    await submit(customOrder, db, fields);
    assert.equal(JSON.parse(briefSizes(sql)).nailSizes, 'all24', JSON.stringify(fields));
    assert.equal(savedSizes(sql, user), saved, `${JSON.stringify(fields)} keeps the saved sizes`);
    assert.match(mailTo(STUDIO_EMAIL), /Nail sizes<\/td><td[^>]*>All 24<\/td>/);
  }
  assert.match(await adminPage(db, studio), /<dt>Nail sizes<\/dt>\s*<dd>All 24<\/dd>/);
});

// Catches: an order with no size answer (an older form or page) refused, or shown with a size line.
test('no size answer still sends the order with no size line', async () => {
  const { sql, db, user, studio } = setup();
  const res = await submit(customOrder, db, {});
  assert.equal(res.headers.get('location'), '/custom-order/thanks');
  assert.equal(JSON.parse(briefSizes(sql)).nailSizes, undefined);
  assert.equal(savedSizes(sql, user), null);
  assert.doesNotMatch(mailTo(STUDIO_EMAIL), /Nail sizes/);
  assert.doesNotMatch(await adminPage(db, studio), /Nail sizes/);
});

const VARIETY = 'No, I want variety';
const briefOf = (sql: DatabaseSync) => JSON.parse(briefSizes(sql));

// Catches: a color that is not #RRGGBB (a name, a short code, a code with more after it) kept, where
// it would reach the saved order and the style attribute of the studio's swatch; or a saved bad
// color (an older or hand-edited row) read back as a color.
test('fingerColor keeps only #RRGGBB, and readBrief drops a saved bad color', () => {
  for (const ok of ['#A1b2C3', '#000000', '#FFFFFF']) assert.equal(fingerColor(ok), ok);
  for (const bad of ['', 'red', '#abc', '#GGGGGG', '#a1b2c3 ', '#a1b2c3;x', 'a1b2c3', '#a1b2c3d', 123, null, undefined]) {
    assert.equal(fingerColor(bad), '', JSON.stringify(bad));
  }
  const b = readBrief(JSON.stringify({ fingers: { thumb: 'gold' }, fingerColors: { thumb: 'red;background:url(x)', index: '#123456' } }));
  assert.deepEqual(b.fingers.slice(0, 2), [['Thumb', 'gold', ''], ['Index', '', '#123456']]);
});

// Catches: colors not saved, a bad value kept, the studio email or admin detail without the swatch
// and code, the finger's text unescaped beside them, a finger with no color losing its text-only row,
// or the customer's email showing colors.
test('"No, I want variety" saves each #RRGGBB color and the studio sees swatch, code and escaped text', async () => {
  const { sql, db, studio } = setup();
  const res = await submit(customOrder, db, {
    uniformity: VARIETY, finger_thumb: '<b>glitter</b>', finger_ring: 'crystals',
    color_thumb: '#A1B2C3', color_index: 'red', color_middle: '#123456" onmouseover="x', color_ring: '', color_pinky: '#ffffff',
  });
  assert.equal(res.headers.get('location'), '/custom-order/thanks');
  assert.deepEqual(briefOf(sql).fingerColors, { thumb: '#A1B2C3', pinky: '#ffffff' });

  const mail = mailTo(STUDIO_EMAIL);
  assert.match(mail, /Finger · thumb<\/td><td[^>]*><span style="[^"]*background:#A1B2C3;[^"]*"><\/span> #A1B2C3 &lt;b&gt;glitter&lt;\/b&gt;<\/td>/);
  assert.match(mail, /Finger · pinky<\/td><td[^>]*><span style="[^"]*background:#ffffff;[^"]*"><\/span> #ffffff<\/td>/);
  assert.match(mail, /Finger · ring<\/td><td[^>]*>crystals<\/td>/, 'a finger with no color is its text alone');
  assert.doesNotMatch(mail, /<b>glitter|Finger · index|Finger · middle|onmouseover/);
  assert.doesNotMatch(mailTo(BUYER), /#A1B2C3|#ffffff|glitter/i, 'the customer email shows no colors');

  const page = await adminPage(db, studio);
  assert.match(page, /<dt>Thumb<\/dt>\s*<dd><span class="adm-swatch" style="background:#A1B2C3"><\/span> #A1B2C3 &lt;b&gt;glitter&lt;\/b&gt;<\/dd>/);
  assert.match(page, /<dt>Pinky<\/dt>\s*<dd><span class="adm-swatch" style="background:#ffffff"><\/span> #ffffff<\/dd>/);
  assert.match(page, /<dt>Ring<\/dt>\s*<dd>crystals<\/dd>/);
  assert.match(page, /<dt>Index<\/dt>\s*<dd><\/dd>/);
  assert.doesNotMatch(page, /<b>glitter/);
});

/** Sends the order and checks it went through with no colors saved or shown, the ring's text alone. */
async function assertSentWithoutColors(fields: Record<string, string>) {
  const { sql, db, studio } = setup();
  const res = await submit(customOrder, db, { finger_ring: 'crystals', ...fields });
  assert.equal(res.headers.get('location'), '/custom-order/thanks');
  assert.equal(briefOf(sql).fingerColors, undefined);
  assert.doesNotMatch(mailTo(STUDIO_EMAIL), /<span style=|#A1B2C3/);
  assert.match(mailTo(STUDIO_EMAIL), /Finger · ring<\/td><td[^>]*>crystals<\/td>/);
  const page = await adminPage(db, studio);
  assert.doesNotMatch(page, /adm-swatch|#A1B2C3/);
  assert.match(page, /<dt>Ring<\/dt>\s*<dd>crystals<\/dd>/);
}

// Catches: colors saved or shown for an answer that hides the fingers ("Yes, uniform look").
test('colors sent with "Yes, uniform look" are dropped', () =>
  assertSentWithoutColors({ uniformity: 'Yes, uniform look', color_thumb: '#A1B2C3' }));

// Catches: an order with no colors refused, or shown with a swatch (as an order saved before #43 must not be).
test('"No, I want variety" with no colors still sends and shows the text alone', () =>
  assertSentWithoutColors({ uniformity: VARIETY }));

// Catches (#50): Step 1 with no required "State we ship to" box or its helper message, the typed
// name saved as typed (not the 2-letter code), or the state missing from the studio email,
// /admin/orders and the Confirm form's prefilled box.
test('Step 1 State: required with its message; "connecticut" is saved as CT and shown to the studio', async () => {
  const { sql, db, studio } = setup();
  const page = await (await call(customOrder, '/', {}, env(db))).text();
  const step1 = page.slice(page.indexOf('data-co-pane="1"'), page.indexOf('data-co-pane="2"'));
  assert.match(step1, /<label for="co-state">State we ship to <span class="co-req">\*<\/span><\/label>\s*<input id="co-state" name="state" required [^>]*data-co-required data-co-state>/);
  assert.ok(step1.includes('<p class="co-inline-error" id="co-state-err" data-co-state-error hidden>Please enter your state, like CT or Connecticut.</p>'));
  assert.ok(page.includes('<script type="application/json" id="us-states">'), 'the page carries the state lookup');
  assert.ok(page.includes('<script src="/js/us-states.js" defer></script>'), 'the page loads the state reader custom-order.js calls');

  const res = await submit(customOrder, db, { state: ' connecticut ' });
  assert.equal(res.headers.get('location'), '/custom-order/thanks');
  assert.equal(briefOf(sql).state, 'CT');
  assert.equal(readBrief(briefSizes(sql)).state, 'CT');
  assert.match(mailTo(STUDIO_EMAIL), /State we ship to<\/td><td[^>]*>CT<\/td>/);
  const admin = await adminPage(db, studio);
  assert.match(admin, /<dt>State we ship to<\/dt>\s*<dd>CT<\/dd>/);
  assert.match(admin, /<input type="text" name="state" required maxlength="40" placeholder="CT" value="CT">/, 'the Confirm form has the state filled in');
});

// Catches (#50): a missing or unknown state (an old page, a script off) saved and emailed.
test('Step 1 State: missing or "Conn" is refused with the state message and nothing is saved or sent', async () => {
  const { sql, db } = setup();
  for (const state of ['', 'Conn']) {
    emails = [];
    const res = await submit(customOrder, db, { state });
    assert.equal(res.headers.get('location'), '/custom-order?error=invalid_state#co-form', `state ${JSON.stringify(state)}`);
    assert.deepEqual(emails, [], `no email for state ${JSON.stringify(state)}`);
  }
  assert.equal(sql.prepare(`SELECT COUNT(*) AS n FROM custom_orders`).get()?.n, 0);
  const page = await (await call(customOrder, '/?error=invalid_state', {}, env(db))).text();
  assert.ok(page.includes('<div class="alert alert-error">Please enter your state, like CT or Connecticut.</div>'));
});

// Catches (#50): a saved brief with a bad state read back as a state (it would fill the Confirm box).
test('readBrief gives the saved state code, and "" for none or a value that is no state', () => {
  assert.equal(readBrief(JSON.stringify({ state: 'NY' })).state, 'NY');
  assert.equal(readBrief(JSON.stringify({ state: 'XX' })).state, '');
  assert.equal(readBrief('{}').state, '');
});
