// Inspiration photos saved to R2 (ORDER_PHOTOS) and shown on /admin/orders, and the
// multipart submit's repeated style and finish fields (#46). The
// .tsx routes use extensionless imports Node cannot load, so they are bundled once
// with esbuild (installed with wrangler) and driven with app.request(), over the
// in-memory D1 (real migrations) and R2 of test/helpers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { build } from 'esbuild';
import { Hono } from 'hono';
import { STUDIO_EMAIL } from '../src/lib/admin.ts';
import { MAX_PHOTO_BYTES, pickPhotos, savePhotos } from '../src/lib/order-photos.ts';
import { addUser, memoryDb } from './helpers/memory-db.ts';
import { memoryBucket } from './helpers/memory-r2.ts';
import { signedIn } from './helpers/signed-in.ts';

type App = { request: (path: string, init: RequestInit, env: object, ctx: object) => Promise<Response> };
let customOrder: App;
let customOrderCsrf: App;
let admin: Parameters<Hono['route']>[1];

const RESEND = 'https://api.resend.com/emails';
type Sent = { to: string[]; html: string; attachments?: { filename: string; content: string }[] };
let emails: Sent[] = [];
/** When set, Resend refuses any email with attachments, as it does one too large. */
let refuseAttachments = false;

/** Every email sent to the studio, in order. */
const studioMails = () => emails.filter((e) => e.to.includes(STUDIO_EMAIL));

/** The html of the one email sent to `to`; fails when none was sent. */
function mailTo(to: string): string {
  const m = emails.find((e) => e.to.includes(to));
  assert.ok(m, `no email to ${to}`);
  return m.html;
}
const realFetch = globalThis.fetch;
const realWarn = console.warn;

before(async () => {
  const out = await build({
    entryPoints: ['src/routes/custom-order.tsx', 'src/routes/admin.tsx', 'src/lib/csrf.ts'],
    bundle: true, format: 'esm', platform: 'node', write: false, outdir: 'out', logLevel: 'silent',
  });
  const load = async (name: string) => {
    const file = out.outputFiles.find((f) => f.path.endsWith(`/${name}.js`));
    assert.ok(file, `no bundle for ${name}`);
    return import(`data:text/javascript;base64,${Buffer.from(file.text).toString('base64')}`);
  };
  const route = await load('custom-order');
  customOrder = signedIn(route.default);
  // /custom-order behind the global csrf middleware, as src/index.ts mounts it: csrf parses
  // the multipart body before the handler does.
  const withCsrf = new Hono();
  withCsrf.use('*', (await load('csrf')).csrf);
  withCsrf.route('/', route.default);
  customOrderCsrf = signedIn(withCsrf as unknown as App);
  admin = (await load('admin')).default;
  console.warn = () => {};
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === RESEND) {
      // sendEmail sends a Blob body when there are attachments, a string otherwise.
      const sent: Sent = JSON.parse(await new Response(init?.body).text());
      emails.push(sent);
      if (refuseAttachments && sent.attachments) return new Response('too large', { status: 422 });
      return Response.json({ id: 'e1' });
    }
    return new Response('not stubbed', { status: 404 });
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
  console.warn = realWarn;
});

/** The one saved order's reference and photo names, read from the custom_orders table. */
function savedOrder(sql: DatabaseSync): { id: string; photoNames: string[] } {
  const rows = sql.prepare(`SELECT id, brief_json FROM custom_orders`).all() as { id: string; brief_json: string }[];
  assert.equal(rows.length, 1, 'one custom_orders row');
  return { id: rows[0].id, photoNames: JSON.parse(rows[0].brief_json).photoNames };
}

function env(db: D1Database, bucket?: R2Bucket) {
  const kv = { get: async () => null, put: async () => undefined, delete: async () => undefined };
  return {
    DB: db, CACHE: kv, SESSIONS: kv, SITE_ORIGIN: 'https://example.test', ORDER_PHOTOS: bucket,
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

/** /admin as index.ts mounts it, with authLoader's user_id set to `userId`. */
function adminApp(userId: number | undefined): App {
  const app = new Hono<{ Variables: { user_id?: number } }>();
  app.use('*', async (c, next) => { if (userId) c.set('user_id', userId); await next(); });
  app.route('/admin', admin);
  return app as unknown as App;
}

const png = (name: string, size = 4) => new File([new Uint8Array(size).fill(7)], name, { type: 'image/png' });
const ORDER = { firstName: 'Ana', lastName: 'B', email: 'ana@example.test', state: 'CT' };

function submit(fields: Record<string, string>, files: File[] = []): RequestInit {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  for (const f of files) body.append('photos', f);
  return { method: 'POST', body };
}

// Catches: a file of the wrong type or size stored, a 13th photo kept, or a refused file's name lost.
test('savePhotos stores PNG, JPG and HEIC at ref/i and keeps every name of the first 12', async () => {
  const { store, bucket } = memoryBucket();
  const files = [
    png('a.png'),
    new File(['j'], 'b.JPG', { type: 'image/jpeg' }),
    new File(['h'], 'c.heic', { type: '' }),
    new File(['g'], 'd.gif', { type: 'image/gif' }),
    new File([new Uint8Array(MAX_PHOTO_BYTES + 1)], 'e.png', { type: 'image/png' }),
    'not a file',
    ...Array.from({ length: 8 }, (_, i) => png(`f${i}.png`)),
  ];
  const photos = pickPhotos(files);
  await savePhotos(bucket, 'FOTHY-CO-AB12CD', photos);
  assert.deepEqual(photos.map((p) => p.name), ['a.png', 'b.JPG', 'c.heic', 'd.gif', 'e.png', 'f0.png', 'f1.png', 'f2.png', 'f3.png', 'f4.png', 'f5.png', 'f6.png']);
  assert.deepEqual([...store.keys()], ['0', '1', '2', '5', '6', '7', '8', '9', '10', '11'].map((n) => `FOTHY-CO-AB12CD/${n}`));
  assert.deepEqual([0, 1, 2].map((n) => store.get(`FOTHY-CO-AB12CD/${n}`)?.type), ['image/png', 'image/jpeg', 'image/heic']);
});

// Catches: the upload still sending names only, or the email still asking for replies with images.
test('submit with ORDER_PHOTOS bound: images stored under the reference, email links the orders page', async () => {
  const { store, bucket } = memoryBucket();
  const { sql, db } = memoryDb();
  addUser(sql, ORDER.email); // the signed-in account (id 1) the order is saved under
  const res = await call(customOrder, '/submit', submit({ ...ORDER, photo_names: 'stale.png' }, [png('one.png'), png('two.png')]), env(db, bucket));
  assert.equal(res.headers.get('location'), '/custom-order/thanks');
  const { id: ref, photoNames } = savedOrder(sql);
  assert.match(ref, /^FOTHY-CO-[A-Z0-9]+$/);
  assert.deepEqual([...store.keys()], [`${ref}/0`, `${ref}/1`]);
  assert.deepEqual(photoNames, ['one.png', 'two.png']);
  const studio = mailTo(STUDIO_EMAIL);
  const customer = mailTo(ORDER.email);
  assert.match(studio, /href="https:\/\/example\.test\/admin\/orders"/);
  assert.doesNotMatch(studio, /reply with the images/);
  assert.doesNotMatch(customer, /reply to this email with images/);
});

/** A photo of `size` bytes that differ from each other, so a base64 chunk joined wrong cannot decode to it. */
const varied = (name: string, size: number) =>
  new File([Uint8Array.from({ length: size }, (_, i) => (i * 7 + 3) % 256)], name, { type: 'image/jpeg' });

// Catches #49: only the names reaching the studio without the bucket, an attachment whose
// bytes differ from the upload (base64 parts of a photo over one 24576-byte chunk joined
// wrong), photos attached to the customer's approved thank-you email (#26), the customer's
// name in an attachment name, or the admin page saying "photo not saved" for attached ones.
test('submit with ORDER_PHOTOS unbound: the studio email has both photos attached, the customer none', async () => {
  const { sql, db } = memoryDb();
  addUser(sql, ORDER.email); // the signed-in account (id 1) the order is saved under
  const studioId = addUser(sql, STUDIO_EMAIL);
  const one = png('<b>one</b>.png', 10);
  const two = varied('two.jpg', 60_000);
  const res = await call(customOrder, '/submit', submit(ORDER, [one, two]), env(db));
  assert.equal(res.headers.get('location'), '/custom-order/thanks');
  const { id: ref } = savedOrder(sql);
  assert.deepEqual([briefOf(sql).photoNames, briefOf(sql).attachedPhotos], [['<b>one</b>.png', 'two.jpg'], [0, 1]]);
  const studio = studioMails();
  assert.equal(studio.length, 1, 'one studio email');
  const files = studio[0].attachments ?? [];
  assert.deepEqual(files.map((a) => a.filename), [`${ref}-1.png`, `${ref}-2.jpg`]);
  for (const [i, f] of [one, two].entries()) {
    assert.ok(Buffer.from(files[i].content, 'base64').equals(Buffer.from(await f.arrayBuffer())), `attachment ${i + 1} bytes`);
  }
  assert.match(studio[0].html, /Inspiration photos/);
  assert.match(studio[0].html, /&lt;b&gt;one&lt;\/b&gt;\.png/);
  assert.match(studio[0].html, /2 of 2 photos are attached to this email/);
  assert.doesNotMatch(studio[0].html, /reply with the images|attached by name/);
  const customer = emails.filter((e) => e.to.includes(ORDER.email));
  assert.equal(customer.length, 1, 'one customer email');
  assert.equal(customer[0].attachments, undefined);
  const page = await (await call(adminApp(studioId), '/admin/orders', {}, env(db))).text();
  assert.match(page, /two\.jpg: sent with the order email/);
  assert.doesNotMatch(page, /photo not saved/);
});

// Catches #49: a GIF or an over-10MB file attached (or dropped from the list without a word).
// The 20MB total is counted by the same pickPhotos (test/order-photos-limits.test.ts).
test('submit: a file of the wrong type or over 10MB is not attached and is named as not attached', async () => {
  const { sql, db } = memoryDb();
  addUser(sql, ORDER.email);
  const files = [png('ok.png'), new File(['g'], 'x.gif', { type: 'image/gif' }), new File([new Uint8Array(MAX_PHOTO_BYTES + 1)], 'big.png', { type: 'image/png' })];
  await call(customOrder, '/submit', submit(ORDER, files), env(db));
  const [studio] = studioMails();
  assert.deepEqual(studio.attachments?.map((a) => a.filename.split('-').pop()), ['1.png']);
  assert.match(studio.html, /<li>x\.gif \(not attached\)<\/li><li>big\.png \(not attached\)<\/li>/);
  assert.match(studio.html, /1 of 3 photos are attached to this email/);
  assert.match(studio.html, /Ask Ana to reply with the images not attached/);
  assert.deepEqual(briefOf(sql).attachedPhotos, [0]);
});

// Catches #52: an iPhone HEIC the browser labels application/octet-stream left out, or a
// generic or wrong type let through because its extension is on the list.
test('submit: IMG.HEIC as application/octet-stream is attached as .heic; notes.txt as octet-stream and a.jpg as text/plain are not', async () => {
  const { sql, db } = memoryDb();
  addUser(sql, ORDER.email);
  const files = [
    new File(['h'], 'IMG.HEIC', { type: 'application/octet-stream' }),
    new File(['t'], 'notes.txt', { type: 'application/octet-stream' }),
    new File(['j'], 'a.jpg', { type: 'text/plain' }),
  ];
  await call(customOrder, '/submit', submit(ORDER, files), env(db));
  const [studio] = studioMails();
  assert.deepEqual(studio.attachments?.map((a) => a.filename.split('-').pop()), ['1.heic']);
  assert.match(studio.html, /<li>notes\.txt \(not attached\)<\/li><li>a\.jpg \(not attached\)<\/li>/);
  assert.deepEqual(briefOf(sql).attachedPhotos, [0]);
});

// Catches #49: a studio email lost when Resend refuses the one with photos, a retry that
// still carries them, or the saved brief still saying they were sent with the email.
// Also catches #50: the retry's rewrite of the brief dropping the ship-to state.
test('submit: a refused send with attachments is sent once more without them, and the order is saved', async () => {
  const { sql, db } = memoryDb();
  addUser(sql, ORDER.email);
  refuseAttachments = true;
  try {
    const res = await call(customOrder, '/submit', submit(ORDER, [png('one.png'), png('two.png')]), env(db));
    assert.equal(res.headers.get('location'), '/custom-order/thanks');
  } finally {
    refuseAttachments = false;
  }
  const studio = studioMails();
  assert.deepEqual(studio.map((e) => e.attachments?.length), [2, undefined]);
  assert.match(studio[1].html, /The photos could not be attached to this email/);
  assert.match(studio[1].html, /0 of 2 photos are attached/);
  assert.deepEqual([briefOf(sql).photoNames, briefOf(sql).attachedPhotos, briefOf(sql).state], [['one.png', 'two.png'], [], 'CT']);
});

/** A submit whose `lists` fields are sent once per value, as the browser sends checked checkboxes. */
function submitLists(lists: Record<string, string[]>, files: File[] = [], fields: Record<string, string> = ORDER): RequestInit {
  const init = submit(fields, files);
  for (const [k, vs] of Object.entries(lists)) for (const v of vs) (init.body as FormData).append(k, v);
  return init;
}

const briefOf = (sql: DatabaseSync) =>
  JSON.parse((sql.prepare(`SELECT brief_json FROM custom_orders`).get() as { brief_json: string }).brief_json);

// Catches #46: parseBody() (here after csrf's own parse, as on the site) keeping only the last
// style and finish, an unknown value kept, the form's order lost, or a single field sent twice read as a list.
test('submit through csrf keeps every chosen style and finish in the saved order, studio email and /admin/orders', async () => {
  const { store, bucket } = memoryBucket();
  const { sql, db } = memoryDb();
  addUser(sql, ORDER.email); // the signed-in account (id 1) the order is saved under
  const studioId = addUser(sql, STUDIO_EMAIL);
  const init = submitLists(
    { styles: ['Ombre / Gradient', 'Made Up', 'French Tip'], finishes: ['Matte', 'Glossy', 'Chrome'], shape: ['Coffin', 'Almond'] },
    [png('one.png'), png('two.png'), png('three.png')],
    { ...ORDER, _csrf: 'csrftok' },
  );
  // The site's form sends its token as the _csrf field, with no x-csrf-token header.
  init.headers = { cookie: '__Host-csrf=csrftok' };
  const res = await call(customOrderCsrf, '/submit', init, env(db, bucket));
  assert.equal(res.headers.get('location'), '/custom-order/thanks');
  const brief = briefOf(sql);
  assert.deepEqual(brief.styles, ['French Tip', 'Ombre / Gradient']);
  assert.deepEqual(brief.finishes, ['Glossy', 'Matte', 'Chrome']);
  assert.equal(brief.shape, 'Almond');
  assert.deepEqual(brief.photoNames, ['one.png', 'two.png', 'three.png']);
  assert.equal(store.size, 3);
  const studio = mailTo(STUDIO_EMAIL);
  assert.match(studio, /French Tip, Ombre \/ Gradient/);
  assert.match(studio, /Glossy, Matte, Chrome/);
  assert.doesNotMatch(studio, /Made Up/);
  const page = await (await call(adminApp(studioId), '/admin/orders', {}, env(db, bucket))).text();
  assert.match(page, /French Tip, Ombre \/ Gradient/);
  assert.match(page, /Glossy, Matte, Chrome/);
});

/** Submits `styles` alone and returns the saved brief's styles and finishes. */
async function savedLists(styles: string[]) {
  const { sql, db } = memoryDb();
  addUser(sql, ORDER.email);
  const res = await call(customOrder, '/submit', submitLists({ styles }), env(db));
  assert.equal(res.headers.get('location'), '/custom-order/thanks', `styles ${JSON.stringify(styles)}`);
  const brief = briefOf(sql);
  return [brief.styles, brief.finishes];
}

// Catches #46's list reading dropping a lone checkbox, which arrives as a string, not a list.
test('submit with one style saves that one style', async () => {
  assert.deepEqual(await savedLists(['French Tip']), [['French Tip'], []]);
});

// Catches #46's list reading refusing, or inventing a value for, an order with no style chosen.
test('submit with no style saves empty style and finish lists', async () => {
  assert.deepEqual(await savedLists([]), [[], []]);
});

// Catches #49: the form sending only photo names when ORDER_PHOTOS is not bound, or the
// old "reply to our thank-you email" wording coming back.
test('form has the photos file field and the limits hint without the bucket', async () => {
  const { db } = memoryDb();
  const off = await (await call(customOrder, '/', {}, env(db))).text();
  assert.match(off, /<input type="file" name="photos"/);
  assert.match(off, /up to 10MB each and 20MB in all, up to 12 photos\./);
  assert.doesNotMatch(off, /reply to our thank-you email|name="photo_names"/);
});

/** A database with the studio account, another account and one saved order, kept.png and lost.png. */
function seed() {
  const { sql, db } = memoryDb();
  const studio = addUser(sql, STUDIO_EMAIL);
  const other = addUser(sql, 'someone@example.test');
  sql.prepare(`INSERT INTO custom_orders (id, email, brief_json, created_at) VALUES (?, ?, ?, 100)`)
    .run('FOTHY-CO-AB12CD', ORDER.email, JSON.stringify({ photoNames: ['kept.png', 'lost.png'] }));
  return { db, studio, other };
}

// Catches: photos shown as names only, or a photo missing from R2 shown as a broken image.
test('/admin/orders shows saved photos as thumbnail links and a missing one as "photo not saved"', async () => {
  const { store, bucket } = memoryBucket();
  const { db, studio } = seed();
  // Another order's photo first, so this one is on the bucket list's second page.
  store.set('FOTHY-CO-OTHER1/0', { bytes: new Uint8Array([1]), type: 'image/png' });
  store.set('FOTHY-CO-AB12CD/0', { bytes: new Uint8Array([1]), type: 'image/png' });
  const page = await (await call(adminApp(studio), '/admin/orders', {}, env(db, bucket))).text();
  assert.match(page, /<a [^>]*href="\/admin\/orders\/photo\/FOTHY-CO-AB12CD\/0"[^>]*target="_blank"[^>]*><img [^>]*src="\/admin\/orders\/photo\/FOTHY-CO-AB12CD\/0"/);
  assert.match(page, /lost\.png: photo not saved/);
  assert.doesNotMatch(page, /photo\/FOTHY-CO-AB12CD\/1/);
});

// Catches: a photo served to anyone but the studio (a signed-out visitor, another
// account, or a user id with no account, as when the route looks up the wrong id),
// or a missing or out-of-range photo served at all.
test('photo route serves the image only to the studio account', async () => {
  const { store, bucket } = memoryBucket();
  const { db, studio, other } = seed();
  const e = env(db, bucket);
  store.set('FOTHY-CO-AB12CD/0', { bytes: new Uint8Array([1, 2, 3]), type: 'image/png' });
  const path = '/admin/orders/photo/FOTHY-CO-AB12CD/0';
  for (const [who, uid] of [['signed out', undefined], ['another account', other], ['unknown id', 999]] as const) {
    assert.equal((await call(adminApp(uid), path, {}, e)).status, 404, `GET ${path} as ${who}`);
  }
  const ok = await call(adminApp(studio), path, {}, e);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'image/png');
  assert.deepEqual([...new Uint8Array(await ok.arrayBuffer())], [1, 2, 3]);
  for (const p of ['/admin/orders/photo/FOTHY-CO-AB12CD/1', '/admin/orders/photo/FOTHY-CO-AB12CD/12', '/admin/orders/photo/x/0']) {
    assert.equal((await call(adminApp(studio), p, {}, e)).status, 404, `GET ${p} as studio`);
  }
});
