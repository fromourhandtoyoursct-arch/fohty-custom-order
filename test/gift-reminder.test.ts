// The unpaid-gift reminder (#21 D3, src/lib/abandoned-cart.ts sweepUnpaidGifts): the
// Worker's hourly scheduled() over the in-memory D1 (real migrations) and KV, Resend
// stubbed, the clock faked through scheduledTime and each gift's created_at.
// Imports the loader hooks first, so it also runs alone with `node --test`; the source
// is imported after them, as static imports would resolve its extensionless imports
// before the hooks register.
import '../scripts/ts-hooks.mjs';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { memoryDb } from './helpers/memory-db.ts';
import { memoryKv } from './helpers/memory-kv.ts';

const { default: worker } = await import('../src/index.ts');
const { recordGiftPurchase, markGiftPurchasePaid } = await import('../src/lib/gift-purchases.ts');
const { consumeUnsubscribeToken } = await import('../src/lib/abandoned-cart.ts');

const RESEND = 'https://api.resend.com/emails';
const BUYER = 'Ana@Example.test';
const RECIPIENT = 'bea@example.test';
const STARTED = Date.UTC(2026, 11, 24, 12, 0, 0);
const MIN = 60_000;
let mails: { to: string[]; subject: string; html: string; text: string }[] = [];
let sql: DatabaseSync;
let env: Record<string, unknown>;

const realFetch = globalThis.fetch;
const realLog = console.log;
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
  const m = memoryDb();
  sql = m.sql;
  env = {
    DB: m.db, CACHE: memoryKv(), SITE_ORIGIN: 'https://shop.example.test',
    RESEND_API_KEY: 'k', EMAIL_FROM: 'noreply@example.test', EMAIL_FROM_NAME: 'Test',
  };
});

/** A gift started at STARTED, as the purchase route saves it once Square returns the link. */
async function startGift(id: string, senderEmail = BUYER) {
  await recordGiftPurchase(env.DB as D1Database, {
    id: `ref-${id}`, square_order_id: id, gift_kind: 'gift_set', sender_name: 'Ana', sender_email: senderEmail,
    recipient_name: 'Bea Lopez', recipient_email: RECIPIENT, amount_cents: 4500, payment_link_url: `https://square.link/u/${id}?a=1&b=2`,
  });
  sql.prepare(`UPDATE gift_purchases SET created_at = ? WHERE id = ?`).run(STARTED / 1000, `ref-${id}`);
}

async function hourlyCron(at: number) {
  const jobs: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => jobs.push(p), passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
  await worker.scheduled({ cron: '0 * * * *', scheduledTime: at } as ScheduledController, env as never, ctx);
  await Promise.all(jobs);
}

// Catches: a reminder sent before the cart delay, to the recipient, twice, without the
// pay link or sign-off, or for a gift the webhook paid in the meantime.
test('hourly cron: one reminder to the buyer of an unpaid gift after the delay, none for a paid one', async () => {
  await startGift('UNPAID');
  await startGift('PAID');
  await markGiftPurchasePaid(env.DB as D1Database, 'PAID');

  await hourlyCron(STARTED + 59 * MIN);
  assert.equal(mails.length, 0, 'no reminder before the one-hour delay');

  await hourlyCron(STARTED + 61 * MIN);
  await hourlyCron(STARTED + 121 * MIN);
  assert.equal(mails.length, 1, 'exactly one reminder, for the unpaid gift only');
  const [mail] = mails;
  assert.deepEqual(mail.to, [BUYER]);
  assert.equal(mails.filter((m) => m.to.includes(RECIPIENT)).length, 0, 'never to the recipient');
  assert.equal(mail.subject, 'You left your gift in the bag');
  assert.match(mail.html, /Your gift for Bea is still waiting\./);
  assert.match(mail.html, /<strong>Gift amount:<\/strong> \$45\.00/);
  assert.match(mail.html, /href="https:\/\/square\.link\/u\/UNPAID\?a=1&amp;b=2"/);
  assert.match(mail.html, /With love, From Our Hand To Yours/);
  assert.match(mail.html, /href="https:\/\/shop\.example\.test\/unsubscribe\/[A-Za-z0-9_-]{16,128}"/);
  assert.match(mail.text, /https:\/\/square\.link\/u\/UNPAID\?a=1&b=2/);
  assert.doesNotMatch(mail.html + mail.text, /—/, 'no em dash');
});

// Catches: the gift reminder's unsubscribe link not suppressing the buyer, as the cart's does.
test('gift reminder unsubscribe link suppresses the buyer for the next unpaid gift', async () => {
  await startGift('FIRST');
  await hourlyCron(STARTED + 61 * MIN);
  const token = mails[0].html.match(/\/unsubscribe\/([A-Za-z0-9_-]+)"/)![1];
  assert.deepEqual(await consumeUnsubscribeToken(env as never, token), { email: 'ana@example.test' });

  await startGift('SECOND', 'ana@example.test');
  await hourlyCron(STARTED + 121 * MIN);
  assert.equal(mails.length, 1, 'no reminder to an unsubscribed buyer');
});
