// The nail size question on /custom-order (#40): the form shows it, the submit saves the sizes
// on the order and on the account, and the studio email and /admin/orders show them. The .tsx
// routes use extensionless imports Node cannot load, so they are bundled once with esbuild and
// driven with app.request(), over the in-memory D1 (real migrations), as test/order-photos.test.ts does.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { build } from 'esbuild';
import { Hono } from 'hono';
import { STUDIO_EMAIL } from '../src/lib/admin.ts';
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
  for (const [k, v] of Object.entries({ firstName: 'Ana', email: BUYER, length: 'Short', ...fields })) body.append(k, v);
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
