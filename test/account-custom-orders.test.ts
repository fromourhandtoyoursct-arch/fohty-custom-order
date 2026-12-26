// Custom orders on /account/orders and the /account dashboard (#48, src/routes/account.tsx customOrders):
// before, both read only Square orders, so a customer who sent a custom order read "You haven't placed
// any orders yet." and "No orders yet". Runs through the Worker over the in-memory D1, Square stubbed.
// Imports the loader hooks first, so it also runs alone with `node --test`.
import '../scripts/ts-hooks.mjs';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { addUser, memoryDb, signIn } from './helpers/memory-db.ts';

const { default: worker } = await import('../src/index.ts');

const ORIGIN = 'https://shop.example.test';
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const day = (d: number) => Date.UTC(2026, 11, d) / 1000;

let sql: DatabaseSync;
let env: Record<string, unknown>;

// Square's order search for customer C1: SQ-PAID is the Square order a paid custom order's pay link made.
const realFetch = globalThis.fetch;
before(() => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (url.pathname === '/v2/orders/search' && body.query?.filter?.customer_filter?.customer_ids?.[0] === 'C1') {
      return Response.json({ orders: [
        { id: 'SQ-PAID', location_id: 'L1', state: 'OPEN', created_at: '2026-12-10T12:00:00Z', line_items: [{ name: 'Custom set' }] },
        { id: 'SQ-OLD', location_id: 'L1', state: 'COMPLETED', created_at: '2026-12-01T12:00:00Z', line_items: [{ name: 'Shop set' }] },
      ] });
    }
    // 404, not 5xx: squareFetch retries 5xx with backoff.
    return new Response('not stubbed', { status: 404 });
  }) as typeof fetch;
});
after(() => { globalThis.fetch = realFetch; });

beforeEach(() => {
  const m = memoryDb();
  sql = m.sql;
  env = {
    DB: m.db, CACHE: { get: async () => null }, SITE_ORIGIN: ORIGIN, SQUARE_LOCATION_ID: 'L1',
    SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't',
  };
});

function customOrder(id: string, userId: number | null, email: string, status: string, shape: string, createdAt: number, squareOrderId: string | null = null) {
  sql.prepare(`INSERT INTO custom_orders (id, user_id, email, status, brief_json, created_at, square_order_id) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(id, userId, email, status, JSON.stringify({ shape, length: 'Short', styles: ['Chrome'] }), createdAt, squareOrderId);
}

async function page(token: string, path: string): Promise<string> {
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { headers: { cookie: `__Host-session=${token}` } }), env as never, ctx);
  assert.equal(res.status, 200, `GET ${path}`);
  return res.text();
}

const currentOrders = (body: string) => body.match(/Current Orders<\/h3>\s*<div class="acct-dash-card-count">(\d+)<\/div>\s*<p class="acct-dash-card-status">([^<]*)</)?.slice(1);

// Catches: a New custom order missing from /account/orders or the dashboard, its count left out of
// Current Orders, or the "no orders" lines shown beside it (both pages read only Square orders).
test('one New custom order and no Square orders: listed on /account/orders, counted 1 on /account', async () => {
  const { userId, token } = await signIn(sql, 'casey@example.test');
  customOrder('CO-NEW', userId, 'casey@example.test', 'awaiting-review', 'Almond', day(20));
  const orders = await page(token, '/account/orders');
  assert.match(orders, /<h2 class="acct-activity-head">Custom orders<\/h2>/);
  assert.match(orders, /2026-12-20<\/span>\s*<span class="acct-activity-name">Almond · Short · Chrome<\/span>\s*<span class="acct-activity-badge acct-activity-badge-new">New</);
  assert.doesNotMatch(orders, /You haven't placed any orders yet/);
  const dash = await page(token, '/account');
  assert.deepEqual(currentOrders(dash), ['1', '1 in progress']);
  assert.match(dash, /Almond · Short · Chrome/);
  assert.doesNotMatch(dash, /No orders yet|No recent activity yet/);
});

// Catches: another customer's custom order (by user_id, by email with no user_id, or of another user_id
// that only shares this email) shown or counted, or the empty lines changed for a customer with none.
test('no own custom orders: pages as before, and another customer\'s orders never show', async () => {
  const { token } = await signIn(sql, 'casey@example.test');
  const other = addUser(sql, 'robin@example.test');
  customOrder('CO-OTHER-ID', other, 'robin@example.test', 'new', 'Coffin', day(5));
  customOrder('CO-OTHER-EMAIL', null, 'robin@example.test', 'new', 'Coffin', day(5));
  customOrder('CO-OTHER-USER-SAME-EMAIL', other, 'casey@example.test', 'new', 'Coffin', day(5));
  const orders = await page(token, '/account/orders');
  assert.match(orders, /You haven't placed any orders yet/);
  assert.doesNotMatch(orders, /Custom orders<\/h2>|Coffin/);
  const dash = await page(token, '/account');
  assert.deepEqual(currentOrders(dash), ['0', 'No orders yet']);
  assert.match(dash, /No recent activity yet/);
  assert.doesNotMatch(dash, /Coffin/);
  assert.match(await page(token, '/account/custom-orders'), /You haven't placed a custom order yet/);
});

// Catches: a paid custom order counted twice once its Square order comes back for this customer,
// Closed/Done/Spam counted as open, the word Spam shown to the customer, or the activity not merged
// newest first.
test('dashboard counts a paid custom order once, leaves out Closed, Done and Spam, shows Spam as Closed', async () => {
  const { userId, token } = await signIn(sql, 'casey@example.test');
  sql.prepare(`UPDATE users SET square_customer_id = 'C1' WHERE id = ?`).run(userId);
  customOrder('CO-PROG', userId, 'casey@example.test', 'in-progress', 'Almond', day(20));
  customOrder('CO-SPAM', userId, 'casey@example.test', 'spam', 'Stiletto', day(15));
  customOrder('CO-PAID', userId, 'casey@example.test', 'paid', 'Oval', day(9), 'SQ-PAID');
  customOrder('CO-DONE', null, 'casey@example.test', 'done', 'Square', day(5));
  customOrder('CO-CLOSED', userId, 'casey@example.test', 'closed', 'Round', day(3));
  const dash = await page(token, '/account');
  // SQ-PAID (open) and CO-PROG: 2.
  assert.deepEqual(currentOrders(dash), ['2', '2 in progress']);
  assert.doesNotMatch(dash, /Spam|Oval/);
  const at = ['Almond', 'Stiletto', 'orders/SQ-PAID', 'Square · Short', 'Round'].map((s) => dash.indexOf(s));
  assert.ok(at.every((i, n) => i > 0 && (n === 0 || i > at[n - 1]!)), `newest first: ${at}`);
  assert.doesNotMatch(dash, /SQ-OLD/, 'the sixth row is cut');
  assert.match(dash, /Stiletto · Short · Chrome<\/span>\s*<span class="acct-activity-badge acct-activity-badge-closed">Closed</);
  for (const path of ['/account/orders', '/account/custom-orders']) {
    const body = await page(token, path);
    assert.doesNotMatch(body, /Spam|badge-spam/, path);
    assert.match(body, /Stiletto · Short · Chrome<\/span>\s*<span class="acct-activity-badge acct-activity-badge-closed">Closed</, path);
  }
});
