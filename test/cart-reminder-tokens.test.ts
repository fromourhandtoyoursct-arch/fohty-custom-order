// Issue #53: the bag reminder's "Return to my cart" and "Unsubscribe" links share one token
// (src/lib/abandoned-cart.ts issueRecoveryToken). The bag link uses it once within 7 days;
// the unsubscribe link works before or after it, for 30 days. Runs sweepAbandonedCarts over
// the in-memory D1 (real migrations) and KV, Resend stubbed, then GETs both links through the
// Worker. Date.now is faked to issue the token at SENT and click it later.
// Imports the loader hooks first, so it also runs alone with `node --test`.
import '../scripts/ts-hooks.mjs';
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { memoryDb } from './helpers/memory-db.ts';
import { memoryKv } from './helpers/memory-kv.ts';

const { default: worker } = await import('../src/index.ts');
const { sweepAbandonedCarts } = await import('../src/lib/abandoned-cart.ts');

const ORIGIN = 'https://shop.example.test';
const RESEND = 'https://api.resend.com/emails';
const EMAIL = 'ana@example.test';
const SENT = Date.UTC(2026, 11, 24, 12, 0, 0);
const DAY = 86_400_000;
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
let mails: { html: string }[] = [];
let sql: DatabaseSync;
let env: Record<string, unknown>;
let now = SENT;

const realFetch = globalThis.fetch;
const realLog = console.log;
const realNow = Date.now;
before(() => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input instanceof Request ? input.url : input) !== RESEND) return new Response('not stubbed', { status: 404 });
    mails.push(JSON.parse(String(init?.body ?? '{}')));
    return Response.json({ id: 'e1' });
  }) as typeof fetch;
  console.log = () => {};
});
after(() => {
  globalThis.fetch = realFetch;
  console.log = realLog;
});
beforeEach(() => {
  mails = [];
  now = SENT;
  Date.now = () => now;
  const m = memoryDb();
  sql = m.sql;
  env = {
    DB: m.db, CACHE: memoryKv(), SITE_ORIGIN: ORIGIN,
    RESEND_API_KEY: 'k', EMAIL_FROM: 'noreply@example.test', EMAIL_FROM_NAME: 'Test',
  };
});
afterEach(() => { Date.now = realNow; });

/** Send the one bag reminder for a cart idle two hours, and return its token (both links carry it). */
async function remind(): Promise<string> {
  sql.prepare(`INSERT INTO carts (id, email, consent_at, items_json, updated_at) VALUES ('C1', ?, ?, '[]', ?)`)
    .run(EMAIL, SENT / 1000 - 7200, SENT / 1000 - 7200);
  await sweepAbandonedCarts(env as never);
  assert.equal(mails.length, 1, 'one reminder sent');
  const bag = mails[0].html.match(/\/cart\/recover\/([A-Za-z0-9_-]+)"/)![1];
  const unsub = mails[0].html.match(/\/unsubscribe\/([A-Za-z0-9_-]+)"/)![1];
  assert.equal(unsub, bag, 'the reminder links share one token');
  return bag;
}

const get = (path: string) => worker.fetch(new Request(`${ORIGIN}${path}`), env as never, ctx);
const suppressed = () => sql.prepare(`SELECT email FROM suppression_list`).all().map((r) => r.email);
const title = (html: string) => html.match(/<title>([^<]*)<\/title>/)?.[1];

// Catches: the bag link deleting the shared token, so Unsubscribe after it says "Invalid link".
test('bag link then Unsubscribe puts the email on suppression_list', async () => {
  const token = await remind();
  assert.equal((await get(`/cart/recover/${token}`)).headers.get('location'), '/cart?recover=ok');
  const page = await get(`/unsubscribe/${token}`);
  assert.equal(title(await page.text()), 'Unsubscribed · Test');
  assert.deepEqual(suppressed(), [EMAIL]);
  // A repeat still works.
  assert.equal(title(await (await get(`/unsubscribe/${token}`)).text()), 'Unsubscribed · Test');
});

// Catches: marking the token used in place of deleting it letting the bag link restore again.
test('the bag link twice restores once', async () => {
  const token = await remind();
  assert.equal((await get(`/cart/recover/${token}`)).headers.get('location'), '/cart?recover=ok');
  assert.equal((await get(`/cart/recover/${token}`)).headers.get('location'), '/cart?recover=invalid');
});

// Catches: the 30-day token also stretching the bag link past 7 days, or the unsubscribe
// link ending with the bag link's 7 days.
test('on day 20 Unsubscribe works and the bag link does not', async () => {
  // memoryKv keeps no TTL, so record the KV expiration each put asks for.
  const kv = env.CACHE as ReturnType<typeof memoryKv>;
  const expirations: (number | undefined)[] = [];
  const put = kv.put;
  kv.put = async (k: string, v: string, opts?: { expiration?: number }) => { expirations.push(opts?.expiration); return put(k, v); };
  const token = await remind();
  assert.ok(expirations.length === 1 && expirations[0]! > (SENT + 20 * DAY) / 1000, `token still in KV on day 20: ${expirations}`);
  now = SENT + 20 * DAY;
  assert.equal((await get(`/cart/recover/${token}`)).headers.get('location'), '/cart?recover=invalid');
  assert.equal(title(await (await get(`/unsubscribe/${token}`)).text()), 'Unsubscribed · Test');
  assert.deepEqual(suppressed(), [EMAIL]);
});

// Catches: the page title saying "Unsubscribed" over the "Invalid link" message.
test('an unknown unsubscribe token titles the page "Invalid link"', async () => {
  const html = await (await get('/unsubscribe/abcdefghijklmnopqrstuvwx')).text();
  assert.equal(title(html), 'Invalid link · Test');
  assert.deepEqual(suppressed(), []);
});
