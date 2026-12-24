// Started gift purchases (#21 D2, src/lib/gift-purchases.ts): a signed payment.updated
// webhook sent to the real route over the in-memory D1 (real migrations) moves the paid
// order's gift_purchases row out of link_created. Square and Resend are stubbed.
// Imports the loader hooks first, so it also runs alone with `node --test`; the source
// is imported after them, as static imports would resolve its extensionless imports
// before the hooks register.
import '../scripts/ts-hooks.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { memoryDb } from './helpers/memory-db.ts';

const { default: webhooks } = await import('../src/routes/webhooks-square.ts');
const { recordGiftPurchase } = await import('../src/lib/gift-purchases.ts');

const HOOK_URL = 'https://shop.test/api/webhooks/square';
const SIG_KEY = 'sig-key';

const realFetch = globalThis.fetch;
const realLog = console.log;
before(() => {
  // 404, not 5xx: squareFetch retries 5xx with backoff; the order lookups of the
  // gift card and gift email steps find nothing, so only the gift_purchases update runs.
  globalThis.fetch = (async () => new Response('not stubbed', { status: 404 })) as typeof fetch;
  console.log = () => {};
});
after(() => {
  globalThis.fetch = realFetch;
  console.log = realLog;
});

function paymentCompleted(orderId: string) {
  const body = JSON.stringify({
    type: 'payment.updated', event_id: `ev-${orderId}`,
    data: { object: { payment: { id: `PAY-${orderId}`, order_id: orderId, status: 'COMPLETED' } } },
  });
  const sig = createHmac('sha256', SIG_KEY).update(HOOK_URL + body).digest('base64');
  return { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-square-hmacsha256-signature': sig } };
}

// Catches: a paid gift left link_created (still listed unpaid on /admin/orders and, in
// the next slice, sent a reminder), or the update marking another order's gift paid.
test('the paid webhook moves its gift out of link_created and leaves other gifts unpaid', async () => {
  const { sql, db } = memoryDb();
  for (const id of ['GORD1', 'GORD2']) {
    await recordGiftPurchase(db, {
      id: `ref-${id}`, square_order_id: id, gift_kind: 'gift_set', sender_name: 'Ana', sender_email: 'ana@example.test',
      recipient_name: 'Bea', recipient_email: 'bea@example.test', amount_cents: 4000, payment_link_url: `https://square.link/u/${id}`,
    });
  }
  const env = { DB: db, SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't', SQUARE_WEBHOOK_SIGNATURE_KEY: SIG_KEY, WEBHOOK_NOTIFICATION_URL: HOOK_URL };
  const res = await webhooks.request('/api/webhooks/square', paymentCompleted('GORD1'), env);
  assert.equal(res.status, 200);
  const rows = sql.prepare(`SELECT square_order_id, status, paid_at IS NOT NULL AS paid FROM gift_purchases ORDER BY square_order_id`).all();
  assert.deepEqual(rows.map((r) => ({ ...r })), [
    { square_order_id: 'GORD1', status: 'paid', paid: 1 },
    { square_order_id: 'GORD2', status: 'link_created', paid: 0 },
  ]);
});
