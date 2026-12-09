// Gift a Set / Gift a Subscription emails on the chosen date (issue #8, D1): the
// payment step and the daily cron, called directly over the in-memory D1 (real
// migrations) with Square and Resend stubbed and the clock passed in as `now`.
// Imports the loader hooks first, so it also runs alone with `node --test`; the
// source is imported after them, as static imports would resolve its
// extensionless imports before the hooks register.
import '../scripts/ts-hooks.mjs';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { memoryDb } from './helpers/memory-db.ts';

const { sendDueGifts, sendGiftForOrder } = await import('../src/lib/gift-delivery.ts');
const { STUDIO_EMAIL } = await import('../src/lib/admin.ts');

const RECIPIENT = 'friend@example.test';
const RESEND = 'https://api.resend.com/emails';
/** Order metadata Square returns, by order id. */
const orders: Record<string, Record<string, string>> = {};
let mails: { to: string[]; subject: string }[] = [];
let sql: DatabaseSync;
let env: Parameters<typeof sendGiftForOrder>[0];

const realFetch = globalThis.fetch;
before(() => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.href === RESEND) {
      mails.push(JSON.parse(String(init?.body ?? '{}')));
      return Response.json({ id: 'e1' });
    }
    const id = decodeURIComponent(url.pathname.replace('/v2/orders/', ''));
    const metadata = orders[id];
    // 404, not 5xx: squareFetch retries 5xx with backoff.
    if (!metadata) return new Response('not stubbed', { status: 404 });
    return Response.json({ order: { id, metadata, line_items: [{ base_price_money: { amount: 4500 } }] } });
  }) as typeof fetch;
});
after(() => { globalThis.fetch = realFetch; });

beforeEach(() => {
  mails = [];
  const m = memoryDb();
  sql = m.sql;
  env = {
    DB: m.db, RESEND_API_KEY: 'k', EMAIL_FROM: 'noreply@example.test', EMAIL_FROM_NAME: 'Test',
    SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't',
  } as unknown as typeof env;
});

function giftOrder(id: string, deliverOn: string) {
  orders[id] = {
    fothy_kind: 'gift_set', gift_recipient_email: RECIPIENT, gift_recipient_name: 'Friend',
    gift_sender_name: 'Sam', gift_message: 'Enjoy', gift_deliver_on: deliverOn,
  };
}
const toRecipient = () => mails.filter((m) => m.to.includes(RECIPIENT));
const row = (id: string) =>
  sql.prepare(`SELECT status, deliver_on FROM gift_card_activations WHERE square_order_id = ?`).get(id) as { status: string; deliver_on: string | null };

// Paid 2026-12-09 10am Eastern.
const PAID = new Date('2026-12-09T15:00:00Z');

// Bug: the recipient email went out at payment whatever date the buyer chose, and
// no cron ever sent it later.
test('a future-dated gift is stored at payment and the cron sends it once, on its Eastern date, not before', async () => {
  giftOrder('O-future', '2026-12-12');
  await sendGiftForOrder(env, 'O-future', PAID);
  assert.equal(toRecipient().length, 0, 'recipient email sent at payment');
  assert.deepEqual({ ...row('O-future') }, { status: 'scheduled', deliver_on: '2026-12-12' });
  assert.equal(mails.filter((m) => m.to.includes(STUDIO_EMAIL)).length, 1, 'studio told of the paid gift');

  // 10pm Eastern on Dec 11 is already Dec 12 in UTC: still the day before in Eastern time.
  assert.deepEqual(await sendDueGifts(env, new Date('2026-12-12T03:00:00Z')), { due: 0, sent: 0 });
  assert.equal(toRecipient().length, 0, 'sent before its Eastern date');

  assert.deepEqual(await sendDueGifts(env, new Date('2026-12-12T13:00:00Z')), { due: 1, sent: 1 });
  assert.equal(toRecipient().length, 1);
  assert.equal(row('O-future').status, 'active');

  // A second run that day (retry) must not send it again.
  assert.deepEqual(await sendDueGifts(env, new Date('2026-12-12T13:05:00Z')), { due: 0, sent: 0 });
  assert.equal(toRecipient().length, 1, 'sent twice');
});

// Bug this guards: scheduling every dated gift would hold a past-dated (or undated) gift forever.
test('a gift with a past date or no date is sent at payment', async () => {
  giftOrder('O-past', '2026-12-01');
  giftOrder('O-none', '');
  await sendGiftForOrder(env, 'O-past', PAID);
  await sendGiftForOrder(env, 'O-none', PAID);
  assert.equal(toRecipient().length, 2);
  assert.equal(row('O-past').status, 'active');
  assert.equal(row('O-none').status, 'active');
});
