// The lockdown switch (issue #22): with CACHE KV `site:locked` = 1 every page answers
// 503 with the brand notice, except health, Square webhooks, /unlock and a request with
// a valid bypass cookie; cron keeps running. Driven through the Worker's own fetch and
// scheduled() with an in-memory KV (a new one per test, so the 30s cache starts empty).
// Imports the loader hooks first, so it also runs alone with `node --test`.
import '../scripts/ts-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { default: worker } = await import('../src/index.ts');
const { isSiteLocked } = await import('../src/middleware/site-lock.ts');
const { BRAND_HEAD } = await import('../src/views/layout.tsx');

const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const HEADING = '<h1 class="lock-title">We are getting ready.</h1>';
const LINE = '<p class="lock-line">Fresh sets are being made by hand. Back soon.</p>';
const SIGNOFF = '<p class="lock-signoff">With love, From Our Hand To Yours</p>';

function memoryKv(init: Record<string, string> = {}) {
  const data = new Map(Object.entries(init));
  return {
    data,
    // Workers KV throws on a key over 512 bytes; the stub does too.
    get: async (k: string) => {
      if (new TextEncoder().encode(k).length > 512) throw new Error(`KV GET failed: key too long (${k.length})`);
      return data.get(k) ?? null;
    },
    put: async (k: string, v: string) => { data.set(k, v); },
    delete: async (k: string) => { data.delete(k); },
  };
}

function site(kvInit: Record<string, string>) {
  const kv = memoryKv(kvInit);
  const env = { CACHE: kv, SESSIONS: kv, SITE_ORIGIN: 'https://shop.example.test', EMAIL_FROM_NAME: 'From Our Hand To Yours' };
  const fetch = (path: string, init: RequestInit = {}) =>
    worker.fetch(new Request(`https://shop.example.test${path}`, init), env as never, ctx);
  return { kv, env, fetch };
}

// Catches a lock that misses a page or a form post: each must be the notice, not the shop.
test('locked: every page and a POST to /cart answer 503 with the notice', async () => {
  const { fetch } = site({ 'site:locked': '1' });
  const paths = ['/', '/catalog', '/product/x', '/cart', '/checkout', '/subscriptions', '/custom-order', '/style-quiz', '/login', '/account'];
  const requests: [string, RequestInit][] = [...paths.map((p): [string, RequestInit] => [p, {}]), ['/cart', { method: 'POST', body: 'id=1' }]];
  for (const [path, init] of requests) {
    const res = await fetch(path, init);
    const label = `${init.method ?? 'GET'} ${path}`;
    assert.equal(res.status, 503, label);
    assert.equal(res.headers.get('cache-control'), 'no-store', label);
    assert.equal(res.headers.get('retry-after'), '3600', label);
    const body = await res.text();
    for (const text of [HEADING, LINE, SIGNOFF]) assert.ok(body.includes(text), `${label} lacks ${text}`);
    assert.ok(!body.includes('<form') && !body.includes('<nav'), `${label} shows a form or nav`);
    // Catches the notice drifting from the shop's theme colour, fonts and icons.
    assert.ok(body.includes(String(BRAND_HEAD)), `${label} lacks the shared head tags`);
  }
});

// Catches a lock that also blocks health checks or Square webhooks.
test('locked: /health and the webhook routes answer as when open', async () => {
  const { fetch } = site({ 'site:locked': '1' });
  const health = await fetch('/health');
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);
  const square = await fetch('/api/webhooks/square', { method: 'POST', body: '{}' });
  assert.equal(square.status, 401);
  assert.deepEqual(await square.json(), { error: 'missing_signature' });
  assert.equal((await fetch('/webhooks/square')).status, 404);
});

// Catches a lock that stops the cron jobs (abandoned-cart sweep here).
test('locked: the hourly cron still runs its sweep', async () => {
  const sql: string[] = [];
  const db = { prepare: (q: string) => { sql.push(q); return { bind: () => ({ all: async () => ({ results: [] }) }) }; } };
  const kv = memoryKv({ 'site:locked': '1' });
  const jobs: Promise<unknown>[] = [];
  const cronCtx = { waitUntil: (p: Promise<unknown>) => jobs.push(p), passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
  const log = console.log;
  console.log = () => {};
  try {
    await worker.scheduled({ cron: '0 * * * *', scheduledTime: Date.now() } as ScheduledController, { DB: db, CACHE: kv } as never, cronCtx);
    await Promise.all(jobs);
  } finally {
    console.log = log;
  }
  assert.equal(jobs.length, 1);
  assert.ok(sql.some((q) => q.includes('FROM carts')), 'the abandoned-cart query did not run');
});

// Catches a bypass that takes a wrong key, or a cookie that does not open the real site.
test('/unlock: the right key sets the cookie and redirects; a wrong key is refused; the cookie sees the real page', async () => {
  const { fetch } = site({ 'site:locked': '1', 'site:unlock_key': 'right-key-123' });
  const wrong = await fetch('/unlock?key=wrong-key');
  assert.equal(wrong.status, 403);
  // The CSRF middleware sets its own cookie on every page; only the bypass cookie matters here.
  assert.ok(!(wrong.headers.get('set-cookie') ?? '').includes('fothy_unlock'), 'a wrong key set the bypass cookie');
  assert.equal((await fetch('/unlock')).status, 403);

  const right = await fetch('/unlock?key=right-key-123');
  assert.equal(right.status, 302);
  assert.equal(right.headers.get('location'), '/');
  const cookie = right.headers.getSetCookie().find((s) => s.startsWith('fothy_unlock=')) ?? '';
  const m = /^fothy_unlock=([^;]+);/.exec(cookie);
  assert.ok(m, `no fothy_unlock cookie in ${cookie}`);
  for (const attr of ['Max-Age=2592000', 'HttpOnly', 'Secure', 'SameSite=Lax']) assert.ok(cookie.includes(attr), `cookie lacks ${attr}: ${cookie}`);

  const page = await fetch('/about', { headers: { cookie: `fothy_unlock=${m[1]}` } });
  assert.equal(page.status, 200);
  assert.ok(!(await page.text()).includes(HEADING));
  const forged = await fetch('/about', { headers: { cookie: 'fothy_unlock=made-up' } });
  assert.equal(forged.status, 503);
});

// Catches a long forged cookie reaching KV as a key over 512 bytes: KV throws and the
// visitor gets the 500 page with the shop's header and nav instead of the notice.
test('locked: a long forged bypass cookie still gets the 503 notice', async () => {
  const { fetch } = site({ 'site:locked': '1' });
  const res = await fetch('/', { headers: { cookie: `fothy_unlock=${'a'.repeat(600)}` } });
  assert.equal(res.status, 503);
  assert.ok((await res.text()).includes(HEADING));
});

// Catches a lock that closes the site when the key is absent, and /unlock opening with no secret in KV.
test('open: with no site:locked key the real pages answer and /unlock refuses', async () => {
  const { fetch } = site({});
  const page = await fetch('/about');
  assert.equal(page.status, 200);
  assert.ok(!(await page.text()).includes(HEADING));
  assert.equal((await fetch('/unlock?key=')).status, 403);
});

// Catches a cache that never expires (a lock the owner cannot lift) or ignores the 30s bound.
test('isSiteLocked: a flip in KV takes effect after the 30-second cache', async () => {
  const kv = memoryKv({ 'site:locked': '1' });
  assert.equal(await isSiteLocked(kv as never, 0), true);
  kv.data.delete('site:locked');
  assert.equal(await isSiteLocked(kv as never, 29_000), true);
  assert.equal(await isSiteLocked(kv as never, 30_000), false);
});
