// Gift a Set / Gift a Subscription emails on the chosen date (issue #8, D1) and the
// Gift a Set's (#24) and Gift a Subscription's (#54) Square gift card and its email: the payment step and the daily
// cron, called directly over the in-memory D1 (real migrations) with Square and
// Resend stubbed and the clock passed in as `now`.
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
const GAN = '7783000000000000';
/** Order metadata Square returns, by order id. */
const orders: Record<string, Record<string, string>> = {};
let mails: { to: string[]; subject: string; html: string; text?: string }[] = [];
/** Square gift card calls (#24): POST /v2/gift-cards and /v2/gift-cards/activities bodies, in order. */
let cardCalls: { path: string; body: Record<string, any> }[] = [];
/** Which gift card call Square refuses with a 400 (not 5xx: squareFetch retries 5xx with backoff). */
let squareRefuses: '' | 'create' | 'activate' = '';
/** The cards Square holds, by id, with their state. */
let cards: Record<string, { id: string; gan: string; state: string }> = {};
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
    const refused = () => Response.json({ errors: [{ category: 'INVALID_REQUEST_ERROR', code: 'BAD_REQUEST', detail: 'refused' }] }, { status: 400 });
    if (url.pathname === '/v2/gift-cards' || url.pathname === '/v2/gift-cards/activities') {
      const body = JSON.parse(String(init?.body ?? '{}'));
      cardCalls.push({ path: url.pathname, body });
      if (url.pathname === '/v2/gift-cards') {
        if (squareRefuses === 'create') return refused();
        const card = { id: `GC-${Object.keys(cards).length + 1}`, gan: GAN, state: 'PENDING' };
        cards[card.id] = card;
        return Response.json({ gift_card: card });
      }
      if (squareRefuses === 'activate') return refused();
      cards[body.gift_card_activity.gift_card_id].state = 'ACTIVE';
      return Response.json({ gift_card_activity: { id: 'GCA-1' } });
    }
    if (url.pathname.startsWith('/v2/gift-cards/')) {
      const card = cards[decodeURIComponent(url.pathname.slice('/v2/gift-cards/'.length))];
      return card ? Response.json({ gift_card: card }) : new Response('not stubbed', { status: 404 });
    }
    const id = decodeURIComponent(url.pathname.replace('/v2/orders/', ''));
    const metadata = orders[id];
    // 404, not 5xx: squareFetch retries 5xx with backoff.
    if (!metadata) return new Response('not stubbed', { status: 404 });
    return Response.json({ order: {
      id, metadata, line_items: [{ base_price_money: { amount: metadata.fothy_kind === 'gift_subscription' ? 12000 : 4000 } }],
      tenders: [{ type: 'CARD', payment_id: `PAY-${id}`, card_details: { card: { fingerprint: `sq-1-FP-${id}` } } }],
    } });
  }) as typeof fetch;
});
after(() => { globalThis.fetch = realFetch; });

beforeEach(() => {
  mails = [];
  cardCalls = [];
  cards = {};
  squareRefuses = '';
  const m = memoryDb();
  sql = m.sql;
  env = {
    DB: m.db, RESEND_API_KEY: 'k', EMAIL_FROM: 'noreply@example.test', EMAIL_FROM_NAME: 'Test',
    SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't', SQUARE_LOCATION_ID: 'L1',
  } as unknown as typeof env;
});

function giftOrder(id: string, deliverOn: string, extra: Record<string, string> = {}) {
  orders[id] = {
    fothy_kind: 'gift_set', gift_recipient_email: RECIPIENT, gift_recipient_name: 'Friend',
    gift_sender_name: 'Sam', gift_message: 'Enjoy', gift_deliver_on: deliverOn, ...extra,
  };
}
const toRecipient = () => mails.filter((m) => m.to.includes(RECIPIENT));
const toStudio = () => mails.filter((m) => m.to.includes(STUDIO_EMAIL));
const row = (id: string) =>
  sql.prepare(`SELECT status, deliver_on FROM gift_card_activations WHERE square_order_id = ?`).get(id) as { status: string; deliver_on: string | null };
const cardRow = (id: string) => ({ ...(sql.prepare(`SELECT gift_card_id, gan, error FROM gift_card_activations WHERE square_order_id = ?`).get(id) as object) }) as
  { gift_card_id: string | null; gan: string | null; error: string | null };
const creates = () => cardCalls.filter((c) => c.path === '/v2/gift-cards');
const activates = () => cardCalls.filter((c) => c.path === '/v2/gift-cards/activities');
/** The text of each <p> in an email's html, in order. */
const paragraphs = (html: string) => [...html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map((m) => m[1]);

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
  // #24: the card is made at payment, so a Square refusal is known before the date.
  assert.equal(creates().length, 1, 'gift card not created at payment');
  assert.equal(activates().length, 1, 'gift card not activated at payment');
  assert.deepEqual(cardRow('O-future'), { gift_card_id: 'GC-1', gan: GAN, error: null });

  // #24: a replayed payment event makes no second card and sends nothing.
  await sendGiftForOrder(env, 'O-future', PAID);
  assert.equal(toRecipient().length, 0, 'a replayed payment sent the gift early');

  // 10pm Eastern on Dec 11 is already Dec 12 in UTC: still the day before in Eastern time.
  assert.deepEqual(await sendDueGifts(env, new Date('2026-12-12T03:00:00Z')), { due: 0, sent: 0 });
  assert.equal(toRecipient().length, 0, 'sent before its Eastern date');

  assert.deepEqual(await sendDueGifts(env, new Date('2026-12-12T13:00:00Z')), { due: 1, sent: 1 });
  assert.equal(toRecipient().length, 1);
  assert.ok(toRecipient()[0].text?.includes(`Your gift card number: ${GAN}`), 'the dated email lacks the number made at payment');
  assert.equal(row('O-future').status, 'active');

  // A second run that day (retry) and another replayed payment must not send it again or call Square.
  assert.deepEqual(await sendDueGifts(env, new Date('2026-12-12T13:05:00Z')), { due: 0, sent: 0 });
  await sendGiftForOrder(env, 'O-future', PAID);
  assert.equal(toRecipient().length, 1, 'sent twice');
  assert.equal(cardCalls.length, 2, `a second gift card call: ${JSON.stringify(cardCalls.map((c) => c.path))}`);
});

// Bug (#24): a paid Gift a Set made no Square gift card, and its email said "a handcrafted
// nail set" and "Reply to this email" in words the owner rejected, with no number to redeem.
test('a paid undated Gift a Set: one card created and activated for the amount paid, ids stored, one email in the approved words', async () => {
  giftOrder('O-card', '', { gift_sender_name: 'Sam Lee', gift_recipient_name: 'Dana Smith', gift_message: 'Happy birthday, Dana!' });
  await sendGiftForOrder(env, 'O-card', PAID);

  assert.equal(creates().length, 1);
  assert.deepEqual(creates()[0].body, { idempotency_key: 'fohty-gc-O-card', location_id: 'L1', gift_card: { type: 'DIGITAL' } });
  assert.equal(activates().length, 1);
  assert.deepEqual(activates()[0].body, {
    idempotency_key: 'fohty-gca-O-card',
    gift_card_activity: {
      type: 'ACTIVATE', location_id: 'L1', gift_card_id: 'GC-1',
      activate_activity_details: {
        amount_money: { amount: 4000, currency: 'USD' }, reference_id: 'O-card', buyer_payment_instrument_ids: ['sq-1-FP-O-card'],
      },
    },
  });
  assert.deepEqual(cardRow('O-card'), { gift_card_id: 'GC-1', gan: GAN, error: null });

  assert.equal(toRecipient().length, 1);
  const mail = toRecipient()[0];
  assert.equal(mail.subject, 'Sam Lee sent you a From Our Hand To Yours gift card');
  const lines = [
    'Hi Dana,',
    'Sam Lee sent you a $40 From Our Hand To Yours gift card.',
    'Sam\'s message to you: "Happy birthday, Dana!"',
    `Your gift card number: ${GAN}`,
  ];
  assert.deepEqual(paragraphs(mail.html), [...lines, 'With love,<br>From Our Hand To Yours']);
  assert.match(mail.html, /font-style:italic;[^>]*>With love,<br>From Our Hand To Yours/, 'sign-off not italic');
  assert.ok(!/<h1/.test(mail.html), 'a heading adds a sentence the owner did not approve');
  assert.deepEqual(mail.text?.split('\n\n'), [...lines, 'With love,\nFrom Our Hand To Yours']);
  // The rejected wording of 2026-12-24 must not come back.
  for (const banned of ['nail set', 'Reply to this email', 'checkout', 'be in touch', '—']) {
    assert.ok(!(mail.html + mail.text).toLowerCase().includes(banned.toLowerCase()), `gift card email says "${banned}"`);
  }
  assert.equal(row('O-card').status, 'active');
});

// Bug this guards: an empty message printing an empty "Sam's message to you" line.
test('a Gift a Set with no buyer message has no message line', async () => {
  giftOrder('O-nomsg', '', { gift_message: '' });
  await sendGiftForOrder(env, 'O-nomsg', PAID);
  assert.deepEqual(toRecipient()[0].text?.split('\n\n'), ['Hi Friend,', 'Sam sent you a $40 From Our Hand To Yours gift card.', `Your gift card number: ${GAN}`, 'With love,\nFrom Our Hand To Yours']);
});

/** The refused-card checks shared by the two refusal cases: no email, error stored, studio told, row due again. */
function assertCardRefused(id: string) {
  assert.equal(toRecipient().length, 0, 'a recipient email went out with no gift card');
  assert.match(cardRow(id).error ?? '', /refused/, 'the Square error is not on the row');
  assert.equal(cardRow(id).gan, null);
  const studio = toStudio().filter((m) => m.subject.startsWith('Gift card could not be made'));
  assert.equal(studio.length, 1, `studio not told: ${JSON.stringify(toStudio().map((m) => m.subject))}`);
  assert.ok(studio[0].html.includes(id));
  assert.deepEqual({ ...row(id) }, { status: 'scheduled', deliver_on: '2026-12-09' }, 'not left for the daily retry');
}

// Bug (#24): a create Square refuses still emailed the recipient, with no number, or lost the gift.
test('Square refuses the create call: no recipient email, error stored, studio told, the next run makes it and sends', async () => {
  giftOrder('O-nocreate', '');
  squareRefuses = 'create';
  await sendGiftForOrder(env, 'O-nocreate', PAID);
  assertCardRefused('O-nocreate');

  squareRefuses = '';
  assert.deepEqual(await sendDueGifts(env, new Date('2026-12-10T13:00:00Z')), { due: 1, sent: 1 });
  assert.equal(toRecipient().length, 1);
  assert.deepEqual(cardRow('O-nocreate'), { gift_card_id: 'GC-1', gan: GAN, error: null });
});

// Bug (#24): an ACTIVATE Square refuses emailed a number worth nothing, or the retry made a second card.
test('Square refuses ACTIVATE: no recipient email, error stored, studio told; the retry activates the same card', async () => {
  giftOrder('O-noactivate', '');
  squareRefuses = 'activate';
  await sendGiftForOrder(env, 'O-noactivate', PAID);
  assertCardRefused('O-noactivate');

  squareRefuses = '';
  assert.deepEqual(await sendDueGifts(env, new Date('2026-12-10T13:00:00Z')), { due: 1, sent: 1 });
  assert.equal(creates().length, 1, 'the retry created a second card');
  assert.equal(activates().length, 2);
  assert.equal(activates()[1].body.gift_card_activity.gift_card_id, 'GC-1');
  assert.ok(toRecipient()[0].text?.includes(`Your gift card number: ${GAN}`));
});

// Bug (#24 follow-up): a dated Gift a Set whose card Square refuses at payment threw out of
// sendGiftForOrder before the "Gift paid" email, or never told the studio the card failed.
test('a dated Gift a Set whose card Square refuses at payment: studio told, Gift paid still sent, the cron makes it on its date', async () => {
  giftOrder('O-datedrefuse', '2026-12-12');
  squareRefuses = 'create';
  await sendGiftForOrder(env, 'O-datedrefuse', PAID);
  assert.equal(toRecipient().length, 0, 'a recipient email went out with no gift card');
  assert.match(cardRow('O-datedrefuse').error ?? '', /refused/, 'the Square error is not on the row');
  assert.deepEqual({ ...row('O-datedrefuse') }, { status: 'scheduled', deliver_on: '2026-12-12' });
  const refusal = toStudio().filter((m) => m.subject.startsWith('Gift card could not be made'));
  assert.equal(refusal.length, 1, `studio not told: ${JSON.stringify(toStudio().map((m) => m.subject))}`);
  assert.ok(refusal[0].html.includes('the daily gift run tries again on 2026-12-12'), refusal[0].html);
  const paid = toStudio().filter((m) => m.subject.startsWith('Gift paid'));
  assert.equal(paid.length, 1, 'no Gift paid email after the refused card');
  assert.ok(paid[0].html.includes('Recipient email will be sent on 2026-12-12. The gift card could not be made yet'), paid[0].html);

  squareRefuses = '';
  assert.deepEqual(await sendDueGifts(env, new Date('2026-12-12T13:00:00Z')), { due: 1, sent: 1 });
  assert.ok(toRecipient()[0].text?.includes(`Your gift card number: ${GAN}`));
});

// Bug (#54): a paid Gift a Subscription made no Square gift card and sent the old email asking the
// recipient to "Reply to this email with your shape", with no number to redeem.
test('a paid undated Gift a Subscription: one card for 12000 cents, one email in the approved words; a replayed webhook adds nothing', async () => {
  giftOrder('O-sub', '', { fothy_kind: 'gift_subscription', gift_sender_name: 'Dee', gift_recipient_name: 'Pat', gift_message: 'Treat yourself' });
  await sendGiftForOrder(env, 'O-sub', PAID);
  assert.equal(creates().length, 1, 'no gift card created for the subscription');
  assert.equal(activates().length, 1);
  assert.deepEqual(activates()[0].body.gift_card_activity.activate_activity_details.amount_money, { amount: 12000, currency: 'USD' });
  assert.deepEqual(cardRow('O-sub'), { gift_card_id: 'GC-1', gan: GAN, error: null });
  assert.equal(toRecipient().length, 1);
  const mail = toRecipient()[0];
  assert.equal(mail.subject, 'Dee sent you a From Our Hand To Yours gift card');
  assert.deepEqual(mail.text?.split('\n\n'), [
    'Hi Pat,', 'Dee sent you a $120 From Our Hand To Yours gift card.', 'Dee\'s message to you: "Treat yourself"',
    `Your gift card number: ${GAN}`, 'With love,\nFrom Our Hand To Yours',
  ]);
  assert.ok(!(mail.html + mail.text).includes('Reply to this email with your shape'), 'the old subscription email came back');
  assert.equal(row('O-sub').status, 'active');

  await sendGiftForOrder(env, 'O-sub', PAID);
  assert.deepEqual(await sendDueGifts(env, new Date('2026-12-10T13:00:00Z')), { due: 0, sent: 0 });
  assert.equal(cardCalls.length, 2, 'a repeated webhook or run called Square again');
  assert.equal(toRecipient().length, 1, 'a repeated webhook or run sent a second email');
});

// Bug (#54): a dated Gift a Subscription got no card at payment and the old email on its date.
test('a dated Gift a Subscription: card at payment, no email until the daily run on its date sends one, never twice', async () => {
  giftOrder('O-subdated', '2026-12-12', { fothy_kind: 'gift_subscription' });
  await sendGiftForOrder(env, 'O-subdated', PAID);
  assert.equal(toRecipient().length, 0, 'recipient email sent before its date');
  assert.deepEqual({ ...row('O-subdated') }, { status: 'scheduled', deliver_on: '2026-12-12' });
  assert.equal(creates().length, 1, 'gift card not created at payment');
  assert.equal(activates()[0].body.gift_card_activity.activate_activity_details.amount_money.amount, 12000);

  assert.deepEqual(await sendDueGifts(env, new Date('2026-12-12T13:00:00Z')), { due: 1, sent: 1 });
  assert.equal(toRecipient().length, 1);
  assert.ok(toRecipient()[0].text?.includes('Sam sent you a $120 From Our Hand To Yours gift card.'), toRecipient()[0].text);
  assert.ok(toRecipient()[0].text?.includes(`Your gift card number: ${GAN}`));
  assert.ok(toRecipient()[0].text?.includes('Sam\'s message to you: "Enjoy"'));

  assert.deepEqual(await sendDueGifts(env, new Date('2026-12-12T13:05:00Z')), { due: 0, sent: 0 });
  await sendGiftForOrder(env, 'O-subdated', PAID);
  assert.equal(toRecipient().length, 1, 'sent twice');
  assert.equal(cardCalls.length, 2, 'a second gift card call');
});

// Bug (#54): a Gift a Subscription whose card Square refuses must not email the recipient a gift with no number.
test('a Gift a Subscription whose card Square refuses: studio told, no email, the next run makes it and sends', async () => {
  giftOrder('O-subrefuse', '', { fothy_kind: 'gift_subscription' });
  squareRefuses = 'create';
  await sendGiftForOrder(env, 'O-subrefuse', PAID);
  assertCardRefused('O-subrefuse');

  squareRefuses = '';
  assert.deepEqual(await sendDueGifts(env, new Date('2026-12-10T13:00:00Z')), { due: 1, sent: 1 });
  assert.equal(toRecipient().length, 1);
  assert.ok(toRecipient()[0].text?.includes(`Your gift card number: ${GAN}`));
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
