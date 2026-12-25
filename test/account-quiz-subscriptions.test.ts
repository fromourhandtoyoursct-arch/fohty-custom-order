// Paid style quiz (Nail Tech's Pick) orders on /account/subscriptions and the /account dashboard
// (src/routes/account.tsx paidQuizOrders): before, both read only the `subscriptions` table, so a
// paid quiz plan showed nowhere in the account. Runs through the Worker over the in-memory D1.
// Imports the loader hooks first, so it also runs alone with `node --test`.
import '../scripts/ts-hooks.mjs';
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { addUser, memoryDb } from './helpers/memory-db.ts';

const { default: worker } = await import('../src/index.ts');
const { sha256Base64Url } = await import('../src/lib/crypto.ts');

const ORIGIN = 'https://shop.example.test';
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

let sql: DatabaseSync;
let env: Record<string, unknown>;

beforeEach(() => {
  const m = memoryDb();
  sql = m.sql;
  env = { DB: m.db, CACHE: { get: async () => null }, SITE_ORIGIN: ORIGIN, SQUARE_LOCATION_ID: 'L1' };
});

/** Signs a user in the way createSession does: a sessions row keyed by the cookie token's hash. */
async function signIn(email: string): Promise<{ userId: number; token: string }> {
  const userId = addUser(sql, email);
  const token = `session-${userId}`;
  sql.prepare(`INSERT INTO sessions (id_hash, user_id, expires_at) VALUES (?, ?, ?)`)
    .run(await sha256Base64Url(token), userId, Math.floor(Date.now() / 1000) + 3600);
  return { userId, token };
}

function quiz(id: string, userId: number | null, email: string, tier: string, commitment: number, status: string, createdAt: number) {
  sql.prepare(`INSERT INTO style_quiz_orders (id, user_id, email, tier, commitment, shipping, amount_cents, answers_json, status, created_at)
    VALUES (?, ?, ?, ?, ?, 'standard', 12000, '{}', ?, ?)`).run(id, userId, email, tier, commitment, status, createdAt);
}

async function page(token: string, path: string): Promise<string> {
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { headers: { cookie: `__Host-session=${token}` } }), env as never, ctx);
  assert.equal(res.status, 200, `GET ${path}`);
  return res.text();
}

// Catches: a paid quiz plan of this customer missing from /account/subscriptions, a guest row
// (no user_id) under the account's email missed, wrong order, or Pause/Cancel/next charge shown on it.
test('/account/subscriptions lists own paid quiz orders, by user_id or by email when no user_id, newest first', async () => {
  const { userId, token } = await signIn('casey@example.test');
  quiz('Q-OLD', null, 'casey@example.test', 'classic', 3, 'paid', Date.UTC(2026, 11, 1) / 1000);
  quiz('Q-NEW', userId, 'casey@example.test', 'luxe', 6, 'paid', Date.UTC(2026, 11, 20) / 1000);
  const body = await page(token, '/account/subscriptions');
  const luxe = body.indexOf("Nail Tech's Pick: Luxe, 6 months");
  const classic = body.indexOf("Nail Tech's Pick: Classic, 3 months");
  assert.ok(luxe > 0 && classic > luxe, 'both listed, newest first');
  assert.match(body, /Ordered 2026-12-20/);
  assert.match(body, /Ordered 2026-12-01/);
  assert.equal(body.match(/<div class="acct-sub-status">Paid<\/div>/g)?.length, 2);
  assert.doesNotMatch(body, />(Pause|Resume|Cancel)</);
  assert.doesNotMatch(body, /Next charge/);
  assert.doesNotMatch(body, /You don't have any active subscriptions/);
});

// Catches: another customer's quiz order (by user_id, or by email with no user_id), a row of another
// user_id that only shares this email, or an unpaid row of this customer leaking into the list.
test('/account/subscriptions never shows another customer\'s quiz order or one that is not paid', async () => {
  const { userId, token } = await signIn('casey@example.test');
  const other = addUser(sql, 'robin@example.test');
  quiz('Q-OTHER-ID', other, 'robin@example.test', 'luxe', 6, 'paid', 100);
  quiz('Q-OTHER-EMAIL', null, 'robin@example.test', 'luxe', 6, 'paid', 100);
  quiz('Q-OTHER-USER-SAME-EMAIL', other, 'casey@example.test', 'luxe', 6, 'paid', 100);
  for (const status of ['pending', 'link_created', 'link_failed']) quiz(`Q-${status}`, userId, 'casey@example.test', 'luxe', 6, status, 100);
  const body = await page(token, '/account/subscriptions');
  assert.doesNotMatch(body, /Nail Tech's Pick:/);
  assert.match(body, /You don't have any active subscriptions/);
});

// Catches: the empty message showing beside a quiz order, or the dashboard's Subscriptions count
// leaving quiz orders out (it read only the subscriptions table).
test('empty message only when both lists are empty, and the dashboard count includes quiz orders', async () => {
  const { userId, token } = await signIn('casey@example.test');
  assert.match(await page(token, '/account/subscriptions'), /You don't have any active subscriptions/);
  assert.match(await page(token, '/account'), /<div class="acct-dash-card-count">0<\/div>\s*<p class="acct-dash-card-status">No active subscriptions/);

  quiz('Q1', userId, 'casey@example.test', 'classic', 3, 'paid', 100);
  sql.prepare(`INSERT INTO subscriptions (square_subscription_id, user_id, square_customer_id, plan_variation_id, status, start_date) VALUES ('SUB-1', ?, 'C1', 'PV', 'PAUSED', '2026-12-01')`).run(userId);
  const subs = await page(token, '/account/subscriptions');
  assert.doesNotMatch(subs, /You don't have any active subscriptions/);
  assert.match(subs, /Nail Tech's Pick: Classic, 3 months/);
  assert.match(await page(token, '/account'), /<div class="acct-dash-card-count">2<\/div>\s*<p class="acct-dash-card-status">1 active · 1 paused/);
});
