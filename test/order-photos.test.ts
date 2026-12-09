// Inspiration photos saved to R2 (ORDER_PHOTOS) and shown on /admin/orders. The
// .tsx routes use extensionless imports Node cannot load, so they are bundled once
// with esbuild (installed with wrangler) and driven with app.request(); R2 and D1
// are small in-memory fakes of the calls the routes make.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Hono } from 'hono';
import { STUDIO_EMAIL } from '../src/lib/admin.ts';
import { MAX_PHOTO_BYTES, savePhotos } from '../src/lib/order-photos.ts';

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
  customOrder = await load('custom-order');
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

/** The R2 calls the routes make, over a Map. */
function fakeBucket() {
  const store = new Map<string, { bytes: Uint8Array; type?: string }>();
  const bucket = {
    put: async (key: string, value: Blob, opts?: { httpMetadata?: { contentType?: string } }) => {
      store.set(key, { bytes: new Uint8Array(await value.arrayBuffer()), type: opts?.httpMetadata?.contentType });
      return { key };
    },
    // One key a page, so the orders page's paging through the list is exercised.
    list: async (o?: { cursor?: string }) => {
      const keys = [...store.keys()];
      const at = Number(o?.cursor ?? 0);
      return { objects: keys.slice(at, at + 1).map((key) => ({ key })), truncated: at + 1 < keys.length, cursor: String(at + 1) };
    },
    get: async (key: string) => {
      const o = store.get(key);
      return o ? { body: new Blob([o.bytes]).stream(), httpMetadata: { contentType: o.type } } : null;
    },
  };
  return { store, bucket };
}

/** The D1 calls the routes make: the signed-in user's email, the order list, the order insert. */
function fakeDb(userEmail: string | null, orders: { id: string; brief_json: string; created_at: number }[] = []) {
  const inserts: unknown[][] = [];
  const prepare = (q: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => prepare(q, a),
    run: async () => { if (q.includes('INSERT INTO custom_orders')) inserts.push(args); return {}; },
    first: async () => (q.includes('FROM users WHERE id') && userEmail ? { email: userEmail } : null),
    all: async () => ({ results: q.includes('FROM custom_orders') ? orders : [] }),
  });
  return { inserts, db: { prepare: (q: string) => prepare(q) } };
}

function env(db: object, bucket?: object) {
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
  const { store, bucket } = fakeBucket();
  const files = [
    png('a.png'),
    new File(['j'], 'b.JPG', { type: 'image/jpeg' }),
    new File(['h'], 'c.heic', { type: '' }),
    new File(['g'], 'd.gif', { type: 'image/gif' }),
    new File([new Uint8Array(MAX_PHOTO_BYTES + 1)], 'e.png', { type: 'image/png' }),
    'not a file',
    ...Array.from({ length: 8 }, (_, i) => png(`f${i}.png`)),
  ];
  const names = await savePhotos(bucket as unknown as R2Bucket, 'FOTHY-CO-AB12CD', files);
  assert.deepEqual(names, ['a.png', 'b.JPG', 'c.heic', 'd.gif', 'e.png', 'f0.png', 'f1.png', 'f2.png', 'f3.png', 'f4.png', 'f5.png', 'f6.png']);
  assert.deepEqual([...store.keys()], ['0', '1', '2', '5', '6', '7', '8', '9', '10', '11'].map((n) => `FOTHY-CO-AB12CD/${n}`));
  assert.deepEqual([0, 1, 2].map((n) => store.get(`FOTHY-CO-AB12CD/${n}`)?.type), ['image/png', 'image/jpeg', 'image/heic']);
});

// Catches: the upload still sending names only, or the email still asking for replies with images.
test('submit with ORDER_PHOTOS bound: images stored under the reference, email links the orders page', async () => {
  const { store, bucket } = fakeBucket();
  const { db, inserts } = fakeDb(null);
  const res = await call(customOrder, '/submit', submit({ ...ORDER, photo_names: 'stale.png' }, [png('one.png'), png('two.png')]), env(db, bucket));
  assert.equal(res.headers.get('location'), '/custom-order/thanks');
  const ref = String(inserts[0]?.[0]);
  assert.match(ref, /^FOTHY-CO-[A-Z0-9]+$/);
  assert.deepEqual([...store.keys()], [`${ref}/0`, `${ref}/1`]);
  assert.deepEqual(JSON.parse(String(inserts[0][3])).photoNames, ['one.png', 'two.png']);
  const studio = mailTo(STUDIO_EMAIL);
  const customer = mailTo(ORDER.email);
  assert.match(studio, /href="https:\/\/example\.test\/admin\/orders"/);
  assert.doesNotMatch(studio, /reply with the images/);
  assert.doesNotMatch(customer, /reply to this email with images/);
});

// Catches: the names-only fallback broken when no bucket is bound.
test('submit with ORDER_PHOTOS unbound: names only, emails as today', async () => {
  const { db, inserts } = fakeDb(null);
  const res = await call(customOrder, '/submit', submit({ ...ORDER, photo_names: 'one.png|two.png' }), env(db));
  assert.equal(res.headers.get('location'), '/custom-order/thanks');
  assert.deepEqual(JSON.parse(String(inserts[0][3])).photoNames, ['one.png', 'two.png']);
  assert.match(mailTo(STUDIO_EMAIL), /reply with the images/);
  assert.match(mailTo(ORDER.email), /reply to this email with images/);
});

// Catches: the form never sending the files, or the names-only wording shown when photos really upload.
test('form sends the files only when ORDER_PHOTOS is bound', async () => {
  const on = await (await call(customOrder, '/', {}, env(fakeDb(null).db, fakeBucket().bucket))).text();
  assert.match(on, /<input type="file" name="photos"/);
  assert.doesNotMatch(on, /reply to the confirmation email/);
  const off = await (await call(customOrder, '/', {}, env(fakeDb(null).db))).text();
  assert.doesNotMatch(off, /name="photos"/);
  assert.match(off, /reply to the confirmation email/);
});

const SAVED = { id: 'FOTHY-CO-AB12CD', brief_json: JSON.stringify({ photoNames: ['kept.png', 'lost.png'] }), created_at: 100 };

// Catches: photos shown as names only, or a photo missing from R2 shown as a broken image.
test('/admin/orders shows saved photos as thumbnail links and a missing one as "photo not saved"', async () => {
  const { store, bucket } = fakeBucket();
  // Another order's photo first, so this one is on the bucket list's second page.
  store.set('FOTHY-CO-OTHER1/0', { bytes: new Uint8Array([1]), type: 'image/png' });
  store.set('FOTHY-CO-AB12CD/0', { bytes: new Uint8Array([1]), type: 'image/png' });
  const page = await (await call(adminApp(1), '/admin/orders', {}, env(fakeDb(STUDIO_EMAIL, [SAVED]).db, bucket))).text();
  assert.match(page, /<a [^>]*href="\/admin\/orders\/photo\/FOTHY-CO-AB12CD\/0"[^>]*target="_blank"[^>]*><img [^>]*src="\/admin\/orders\/photo\/FOTHY-CO-AB12CD\/0"/);
  assert.match(page, /lost\.png: photo not saved/);
  assert.doesNotMatch(page, /photo\/FOTHY-CO-AB12CD\/1/);
});

// Catches: a photo served to anyone but the studio, or a missing or out-of-range photo served at all.
test('photo route serves the image only to the studio account', async () => {
  const { store, bucket } = fakeBucket();
  store.set('FOTHY-CO-AB12CD/0', { bytes: new Uint8Array([1, 2, 3]), type: 'image/png' });
  const path = '/admin/orders/photo/FOTHY-CO-AB12CD/0';
  for (const [who, uid, email] of [['signed out', undefined, null], ['another account', 2, 'someone@example.test']] as const) {
    assert.equal((await call(adminApp(uid), path, {}, env(fakeDb(email).db, bucket))).status, 404, `GET ${path} as ${who}`);
  }
  const ok = await call(adminApp(1), path, {}, env(fakeDb(STUDIO_EMAIL).db, bucket));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'image/png');
  assert.deepEqual([...new Uint8Array(await ok.arrayBuffer())], [1, 2, 3]);
  for (const p of ['/admin/orders/photo/FOTHY-CO-AB12CD/1', '/admin/orders/photo/FOTHY-CO-AB12CD/12', '/admin/orders/photo/x/0']) {
    assert.equal((await call(adminApp(1), p, {}, env(fakeDb(STUDIO_EMAIL).db, bucket))).status, 404, `GET ${p} as studio`);
  }
});
