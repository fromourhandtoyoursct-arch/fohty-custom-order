// Inspiration photos saved to R2 (ORDER_PHOTOS) and shown on /admin/orders. The
// .tsx routes use extensionless imports Node cannot load, so they are bundled once
// with esbuild (installed with wrangler) and driven with app.request(), over the
// in-memory D1 (real migrations) and R2 of test/helpers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { build } from 'esbuild';
import { Hono } from 'hono';
import { STUDIO_EMAIL } from '../src/lib/admin.ts';
import { MAX_PHOTO_BYTES, savePhotos } from '../src/lib/order-photos.ts';
import { addUser, memoryDb } from './helpers/memory-db.ts';
import { memoryBucket } from './helpers/memory-r2.ts';
import { signedIn } from './helpers/signed-in.ts';

type App = { request: (path: string, init: RequestInit, env: object, ctx: object) => Promise<Response> };
let customOrder: App;
let admin: Parameters<Hono['route']>[1];

const RESEND = 'https://api.resend.com/emails';
let emails: { to: string[]; html: string }[] = [];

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
    const url = String(input instanceof Request ? input.url : input);
    if (url === RESEND) {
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
const ORDER = { firstName: 'Ana', lastName: 'B', email: 'ana@example.test' };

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
  const names = await savePhotos(bucket, 'FOTHY-CO-AB12CD', files);
  assert.deepEqual(names, ['a.png', 'b.JPG', 'c.heic', 'd.gif', 'e.png', 'f0.png', 'f1.png', 'f2.png', 'f3.png', 'f4.png', 'f5.png', 'f6.png']);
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

// Catches: the names-only fallback broken when no bucket is bound, or an unapproved
// photo request added to the customer's approved thank-you email (#26).
test('submit with ORDER_PHOTOS unbound: names only, studio asked to get the images', async () => {
  const { sql, db } = memoryDb();
  addUser(sql, ORDER.email); // the signed-in account (id 1) the order is saved under
  const res = await call(customOrder, '/submit', submit({ ...ORDER, photo_names: 'one.png|two.png' }), env(db));
  assert.equal(res.headers.get('location'), '/custom-order/thanks');
  assert.deepEqual(savedOrder(sql).photoNames, ['one.png', 'two.png']);
  assert.match(mailTo(STUDIO_EMAIL), /reply with the images/);
  assert.doesNotMatch(mailTo(ORDER.email), /Have inspiration photos|reply to this email with images/);
});

// Catches: the form never sending the files, or the names-only wording shown when photos really upload.
test('form sends the files only when ORDER_PHOTOS is bound', async () => {
  const { db } = memoryDb();
  const on = await (await call(customOrder, '/', {}, env(db, memoryBucket().bucket))).text();
  assert.match(on, /<input type="file" name="photos"/);
  assert.doesNotMatch(on, /reply to our thank-you email/);
  const off = await (await call(customOrder, '/', {}, env(db))).text();
  assert.doesNotMatch(off, /name="photos"/);
  // The first email is the thank-you; "confirmation email" is the later price email (#26).
  assert.match(off, /reply to our thank-you email to attach the actual images/);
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
