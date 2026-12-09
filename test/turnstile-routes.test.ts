// The Turnstile check as the real routes run it: /custom-order and /subscriptions
// (contact). The .tsx routes use extensionless imports Node cannot load, so they are
// bundled once with esbuild (installed with wrangler) and driven with app.request().
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

type App = { request: (path: string, init: RequestInit, env: object, ctx: object) => Promise<Response> };
let customOrder: App;
let subs: App;

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const RESEND = 'https://api.resend.com/emails';
let siteverifyReply = { success: false };
let fetched: string[] = [];
const realFetch = globalThis.fetch;
const realWarn = console.warn;

before(async () => {
  const out = await build({
    entryPoints: ['src/routes/custom-order.tsx', 'src/routes/subscriptions.tsx'],
    bundle: true, format: 'esm', platform: 'node', write: false, outdir: 'out', logLevel: 'silent',
  });
  const load = async (name: string) => {
    const file = out.outputFiles.find((f) => f.path.endsWith(`${name}.js`));
    assert.ok(file, `no bundle for ${name}`);
    return (await import(`data:text/javascript;base64,${Buffer.from(file.text).toString('base64')}`)).default as App;
  };
  customOrder = await load('custom-order');
  subs = await load('subscriptions');
  console.warn = () => {};
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    fetched.push(url);
    if (url === SITEVERIFY) return Response.json(siteverifyReply);
    if (url === RESEND) return Response.json({ id: 'e1' });
    // 404, not 5xx: squareFetch retries 5xx with backoff (the plans list on GET /subscriptions).
    return new Response('not stubbed', { status: 404 });
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
  console.warn = realWarn;
});

/** One request against a route with a recording D1 and execution context. */
async function call(app: App, path: string, init: RequestInit, keys: { site?: string; secret?: string }) {
  fetched = [];
  const sql: string[] = [];
  const stmt = (q: string) => {
    const s = { bind: () => s, run: async () => { sql.push(q); return {}; }, first: async () => null, all: async () => ({ results: [] }) };
    return s;
  };
  const kv = { get: async () => null, put: async () => undefined, delete: async () => undefined };
  const env = {
    DB: { prepare: stmt }, CACHE: kv, SESSIONS: kv, SITE_ORIGIN: 'https://example.test',
    EMAIL_FROM: 'noreply@example.test', EMAIL_FROM_NAME: 'Test', RESEND_API_KEY: 'k',
    SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't',
    TURNSTILE_SITE_KEY: keys.site, TURNSTILE_SECRET: keys.secret,
  };
  const pending: Promise<unknown>[] = [];
  const res = await app.request(path, init, env, { waitUntil: (p: Promise<unknown>) => pending.push(p), passThroughOnException() {} });
  await Promise.all(pending);
  return {
    res,
    saved: sql.some((q) => q.includes('INSERT INTO custom_orders')),
    emails: fetched.filter((u) => u === RESEND).length,
    verified: fetched.includes(SITEVERIFY),
  };
}

function post(fields: Record<string, string>): RequestInit {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  return { method: 'POST', body };
}
const ORDER = { firstName: 'Ana', lastName: 'B', email: 'ana@example.test' };
const CONTACT = { name: 'Ana', email: 'ana@example.test', message: 'Hello' };

// Catches: the widget missing from either form with a site key, or shown with none;
// and the widget markup dropping the /js/turnstile-guard.js tag (E2: a no-token
// contact submit would then reach the server and lose the typed message).
test('both forms render the widget only when TURNSTILE_SITE_KEY is set', async () => {
  for (const [app, path] of [[() => customOrder, '/'], [() => subs, '/']] as const) {
    const on = await (await call(app(), path, {}, { site: 'site-1' })).res.text();
    assert.match(on, /class="cf-turnstile" data-sitekey="site-1"/, `GET ${path} with key`);
    assert.match(on, /data-turnstile-error hidden/, `GET ${path} with key`);
    assert.match(on, /<script src="\/js\/turnstile-guard\.js" defer><\/script>/, `GET ${path} with key`);
    const off = await (await call(app(), path, {}, {})).res.text();
    assert.doesNotMatch(off, /cf-turnstile/, `GET ${path} without key`);
    assert.doesNotMatch(off, /turnstile-guard/, `GET ${path} without key`);
  }
});

// Catches: the custom order route dropping the check, or running it after the save/emails.
test('custom order, secret set, invalid token: refused, nothing saved or emailed', async () => {
  siteverifyReply = { success: false };
  const r = await call(customOrder, '/submit', post({ ...ORDER, 'cf-turnstile-response': 'bad' }), { secret: 's' });
  assert.equal(r.res.headers.get('location'), '/custom-order?error=bot_check#co-form');
  assert.deepEqual({ verified: r.verified, saved: r.saved, emails: r.emails }, { verified: true, saved: false, emails: 0 });
});

// Catches: the check refusing a real customer whose token Siteverify accepts.
test('custom order, secret set, valid token: saved and both emails sent', async () => {
  siteverifyReply = { success: true };
  const r = await call(customOrder, '/submit', post({ ...ORDER, 'cf-turnstile-response': 'good' }), { secret: 's' });
  assert.equal(r.res.headers.get('location'), '/custom-order/thanks');
  assert.deepEqual({ saved: r.saved, emails: r.emails }, { saved: true, emails: 2 });
});

// Catches: the custom order form breaking in local/preview builds with no keys.
test('custom order, no keys: saved and emailed as before, no Siteverify call', async () => {
  const r = await call(customOrder, '/submit', post(ORDER), {});
  assert.equal(r.res.headers.get('location'), '/custom-order/thanks');
  assert.deepEqual({ verified: r.verified, saved: r.saved, emails: r.emails }, { verified: false, saved: true, emails: 2 });
});

// Catches: the contact route dropping the check, or running it after the email.
test('contact, secret set, no token: refused and not emailed', async () => {
  const r = await call(subs, '/contact', post(CONTACT), { site: 'site-1', secret: 's' });
  assert.equal(r.res.headers.get('location'), '/subscriptions?contact=bot_check#contact');
  assert.equal(r.emails, 0);
});

// Catches: the contact form breaking in local/preview builds with no keys.
test('contact, no keys: emailed as before', async () => {
  const r = await call(subs, '/contact', post(CONTACT), {});
  assert.equal(r.res.headers.get('location'), '/subscriptions?contact=sent#contact');
  assert.deepEqual({ verified: r.verified, emails: r.emails }, { verified: false, emails: 1 });
});
