// The daily gift cron (issue #8): wrangler.jsonc's crons wired to the Worker's
// scheduled(), and the retry of a gift email that fails on its date. Runs over the
// in-memory D1 (real migrations) with Resend stubbed and the clock passed in.
// Imports the loader hooks first, so it also runs alone with `node --test`; the
// source is imported after them, as static imports would resolve its
// extensionless imports before the hooks register.
import '../scripts/ts-hooks.mjs';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { memoryDb } from './helpers/memory-db.ts';

const { default: worker } = await import('../src/index.ts');
const { sendDueGifts } = await import('../src/lib/gift-delivery.ts');
const { STUDIO_EMAIL } = await import('../src/lib/admin.ts');

const RECIPIENT = 'friend@example.test';
const RESEND = 'https://api.resend.com/emails';
let mails: { to: string[]; subject: string; html: string }[] = [];
/** When set, Resend refuses mail to the recipient with a 422, as it does for an address it rejects (a failed gift email). */
let recipientFails = false;
let sql: DatabaseSync;
let env: Parameters<typeof sendDueGifts>[0];

const realFetch = globalThis.fetch;
before(() => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    // Square and anything else the other crons call: 404, not 5xx, as squareFetch retries 5xx.
    if (url !== RESEND) return new Response('not stubbed', { status: 404 });
    const mail = JSON.parse(String(init?.body ?? '{}'));
    if (recipientFails && mail.to.includes(RECIPIENT)) return new Response('refused', { status: 422 });
    mails.push(mail);
    return Response.json({ id: 'e1' });
  }) as typeof fetch;
});
after(() => { globalThis.fetch = realFetch; });

beforeEach(() => {
  mails = [];
  recipientFails = false;
  const m = memoryDb();
  sql = m.sql;
  env = {
    DB: m.db, RESEND_API_KEY: 'k', EMAIL_FROM: 'noreply@example.test', EMAIL_FROM_NAME: 'Test',
    SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't',
  } as unknown as typeof env;
});

/** A gift paid earlier and stored for its date, as sendGiftForOrder leaves it (its gift card made at payment, #24). */
function scheduledGift(id: string, deliverOn: string) {
  sql.prepare(
    `INSERT INTO gift_card_activations (square_order_id, square_payment_id, recipient_email, recipient_name, sender_name, gift_message, amount_cents, status, deliver_on, gift_kind, gift_card_id, gan)
       VALUES (?, '', ?, 'Friend', 'Sam', 'Enjoy', 4500, 'scheduled', ?, 'gift_set', 'GC-1', '7783000000000000')`
  ).run(id, RECIPIENT, deliverOn);
}
const toRecipient = () => mails.filter((m) => m.to.includes(RECIPIENT));
const status = (id: string) =>
  (sql.prepare(`SELECT status FROM gift_card_activations WHERE square_order_id = ?`).get(id) as { status: string }).status;

/** The crons wrangler.jsonc deploys. Its only comments are whole `//` lines; any other shape fails JSON.parse here. */
function configuredCrons(): string[] {
  const text = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  const config = JSON.parse(text.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n'));
  const crons = config?.triggers?.crons;
  assert.ok(Array.isArray(crons) && crons.length > 0, 'wrangler.jsonc has no triggers.crons');
  return crons;
}

/** Runs scheduled() as Cloudflare does and waits for the work it hands to waitUntil. */
async function runScheduled(cron: string, at: Date) {
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException() {} } as unknown as ExecutionContext;
  await worker.scheduled({ cron, scheduledTime: at.getTime(), noRetry() {} } as ScheduledController, env, ctx);
  await Promise.all(pending);
}

// Bug: scheduled() matches the gift run on a cron string that wrangler.jsonc does
// not deploy (or none runs sendDueGifts), so a dated gift is stored and never sent.
test('one of the crons in wrangler.jsonc, run through scheduled(), sends the gift due that day and marks it active', async () => {
  scheduledGift('O-due', '2026-12-12');
  const day = new Date('2026-12-12T13:00:00Z'); // 8am Eastern on the gift's date.
  const sentBy: string[] = [];
  for (const cron of configuredCrons()) {
    const before = toRecipient().length;
    await runScheduled(cron, day);
    if (toRecipient().length > before) sentBy.push(cron);
  }
  assert.equal(sentBy.length, 1, `crons that sent the gift: ${JSON.stringify(sentBy)}`);
  assert.equal(toRecipient().length, 1);
  assert.equal(status('O-due'), 'active');
});

// Bug: a recipient email that fails on its date is left in 'sending' (or lost)
// with no word to the studio, so the gift is never sent.
test('a gift email that fails on its date goes back to scheduled, tells the studio, and the next day sends it', async () => {
  scheduledGift('O-retry', '2026-12-12');
  recipientFails = true;
  assert.deepEqual(await sendDueGifts(env, new Date('2026-12-12T13:00:00Z')), { due: 1, sent: 0 });
  assert.equal(status('O-retry'), 'scheduled');
  const studio = mails.filter((m) => m.to.includes(STUDIO_EMAIL));
  assert.equal(studio.length, 1, 'studio not told of the failed gift email');
  assert.match(studio[0].subject, /^Gift email failed/);

  recipientFails = false;
  assert.deepEqual(await sendDueGifts(env, new Date('2026-12-13T13:00:00Z')), { due: 1, sent: 1 });
  assert.equal(toRecipient().length, 1);
  assert.equal(status('O-retry'), 'active');
});

// Bug (#0 F1): a recipient Resend always rejects went back to 'scheduled' after every
// failure, so the gift was retried, and the studio emailed, every morning for ever.
test('a gift email Resend always rejects is tried on its date and the next two days, then ends failed', async () => {
  scheduledGift('O-reject', '2026-12-12');
  recipientFails = true;
  for (const day of ['12', '13']) {
    assert.deepEqual(await sendDueGifts(env, new Date(`2026-12-${day}T13:00:00Z`)), { due: 1, sent: 0 });
    assert.equal(status('O-reject'), 'scheduled', `not retried after the try on Dec ${day}`);
  }
  assert.deepEqual(await sendDueGifts(env, new Date('2026-12-14T13:00:00Z')), { due: 1, sent: 0 });
  assert.equal(status('O-reject'), 'failed');
  const studio = mails.filter((m) => m.to.includes(STUDIO_EMAIL));
  assert.equal(studio.length, 3, 'one studio email per try');
  assert.match(studio[2].html, /will not be tried again/, 'the final studio email does not say the gift is given up');

  assert.deepEqual(await sendDueGifts(env, new Date('2026-12-15T13:00:00Z')), { due: 0, sent: 0 });
  assert.equal(mails.length, 3, 'a fourth try, or another studio email, after the gift failed');
});
