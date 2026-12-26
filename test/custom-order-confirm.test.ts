// The studio's Confirm on /admin/orders (#26, slice 2): a price and ship-by date make one Square pay
// link for the custom order and one confirmation email in the approved wording, once per order, and
// only for the studio; the paid event for it (slice 3) sends the approved paid thank-you once and shows
// the order Paid; the hourly sweep (slice 4) reminds at 24 hours and closes at 48. Runs through the whole Worker (session, CSRF) over the in-memory D1 with the
// real migrations, with Square and Resend stubbed. Imports the loader hooks first, so it also runs
// alone with `node --test`.
import '../scripts/ts-hooks.mjs';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { addUser, memoryDb } from './helpers/memory-db.ts';

const { default: worker } = await import('../src/index.ts');
const { STUDIO_EMAIL } = await import('../src/lib/admin.ts');
const { sha256Base64Url } = await import('../src/lib/crypto.ts');

const BUYER = 'casey@example.test';
const ORIGIN = 'https://shop.example.test';
const LINK_URL = 'https://square.link/u/CUSTOM1';
const HOOK_URL = `${ORIGIN}/api/webhooks/square`;
const SIG_KEY = 'sig-key';
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

/** Bodies POSTed to Square's payment-links endpoint. */
let linkBodies: { order: Record<string, unknown> & { metadata: Record<string, string> } }[] = [];
let mails: { to: string[]; subject: string; text?: string; html?: string; reply_to?: string }[] = [];
/** DELETEs of the payment link, Square's answer to them (400 refused, 404 already gone), and whether the Square order reads as paid. */
let linkDeletes = 0;
let deleteStatus = 200;
let squarePaid = false;
let sql: DatabaseSync;
let env: Record<string, unknown>;

const realFetch = globalThis.fetch;
const realWarn = console.warn;
const realLog = console.log;
before(() => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.hostname === 'api.resend.com') {
      mails.push(JSON.parse(String(init?.body ?? '{}')));
      return Response.json({ id: 'e1' });
    }
    if (url.pathname === '/v2/online-checkout/payment-links') {
      linkBodies.push(JSON.parse(String(init?.body ?? '{}')));
      return Response.json({ payment_link: { id: 'PL1', url: LINK_URL, order_id: 'SQ-CUSTOM-1' } });
    }
    if (url.pathname === '/v2/online-checkout/payment-links/PL1') {
      if (init?.method === 'DELETE') {
        linkDeletes += 1;
        if (deleteStatus !== 200) return Response.json({ errors: [{ category: 'INVALID_REQUEST_ERROR', code: 'BAD_REQUEST', detail: 'refused' }] }, { status: deleteStatus });
        return Response.json({ deleted_payment_link_id: 'PL1', cancelled_order_id: 'SQ-CUSTOM-1' });
      }
      return Response.json({ payment_link: { id: 'PL1', url: LINK_URL, order_id: 'SQ-CUSTOM-1' } });
    }
    // The Square order the pay link made, as GET /v2/orders/:id returns it unpaid (OPEN, no tenders) or paid.
    if (url.pathname === '/v2/orders/SQ-CUSTOM-1') {
      return Response.json({ order: {
        id: 'SQ-CUSTOM-1', state: squarePaid ? 'COMPLETED' : 'OPEN', total_money: { amount: 6890, currency: 'USD' },
        line_items: [{ name: 'Custom set', quantity: '1' }],
        metadata: { fothy_kind: 'custom_order', fothy_custom_order_id: 'FOTHY-CO-ABC' },
      } });
    }
    // 404, not 5xx: squareFetch retries 5xx with backoff.
    return new Response('not stubbed', { status: 404 });
  }) as typeof fetch;
  console.log = () => {};
  console.warn = () => {};
});
after(() => {
  globalThis.fetch = realFetch;
  console.log = realLog;
  console.warn = realWarn;
});

beforeEach(() => {
  linkBodies = [];
  mails = [];
  linkDeletes = 0;
  deleteStatus = 200;
  squarePaid = false;
  const m = memoryDb();
  sql = m.sql;
  env = {
    DB: m.db, CACHE: { get: async () => null }, SITE_ORIGIN: ORIGIN, EMAIL_FROM_NAME: 'Test',
    RESEND_API_KEY: 'k', EMAIL_FROM: 'noreply@example.test', SQUARE_LOCATION_ID: 'L1', SQUARE_CT_TAX_ID: 'TAX-CT',
    SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't',
    SQUARE_WEBHOOK_SIGNATURE_KEY: SIG_KEY, WEBHOOK_NOTIFICATION_URL: HOOK_URL,
  };
  // With nail sizes, so the word-for-word checks of the confirmed, reminder and closed emails
  // also catch a customer email that starts to show the sizes (#40: they never do).
  sql.prepare(`INSERT INTO custom_orders (id, email, status, brief_json, created_at) VALUES ('FOTHY-CO-ABC', ?, 'in-progress', ?, 1000)`)
    .run(BUYER, JSON.stringify({ firstName: 'Casey', lastName: 'Rowe', email: BUYER, nailSizes: { left: ['L', 'M', 'M', 'S', 'XS'], right: null } }));
});

/** Signs a user in the way createSession does: a sessions row keyed by the cookie token's hash. */
async function signIn(email: string): Promise<string> {
  const userId = addUser(sql, email);
  const token = `session-${userId}`;
  sql.prepare(`INSERT INTO sessions (id_hash, user_id, expires_at) VALUES (?, ?, ?)`)
    .run(await sha256Base64Url(token), userId, Math.floor(Date.now() / 1000) + 3600);
  return token;
}

/** The Confirm form as the order card submits it, with the CSRF cookie and field; no session when signed out. */
async function confirm(session: string | null, price = '65.00', shipBy = '2099-01-15', state = 'Connecticut') {
  const cookie = `__Host-csrf=fixedcsrftoken${session ? `; __Host-session=${session}` : ''}`;
  const res = await worker.fetch(new Request(`${ORIGIN}/admin/orders/FOTHY-CO-ABC/confirm`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _csrf: 'fixedcsrftoken', price, ship_by: shipBy, state }).toString(),
  }), env as never, ctx);
  return { status: res.status, body: await res.text() };
}

function savedOrder() {
  return sql.prepare(`SELECT status, price_cents, ship_by, confirmed_at, payment_link_id, square_order_id FROM custom_orders WHERE id = 'FOTHY-CO-ABC'`).get();
}

// Catches: a Confirm that makes no Square link tagged for the custom thank-you, leaves Square's own
// tax rules on or a Connecticut order without the CT tax (#50), or emails anything but the approved
// wording with the price, ship-by date and link.
test('the studio confirms an order: one tagged pay link and one confirmation email in the approved wording', async () => {
  const made = await confirm(await signIn(STUDIO_EMAIL));
  assert.equal(made.status, 200, made.body);
  assert.ok(made.body.includes(LINK_URL), 'the page shows the link');

  assert.equal(linkBodies.length, 1);
  const order = linkBodies[0].order;
  assert.deepEqual(order.metadata, { fothy_kind: 'custom_order', fothy_custom_order_id: 'FOTHY-CO-ABC' });
  assert.deepEqual(order.pricing_options, { auto_apply_taxes: false });
  assert.deepEqual(order.taxes, [{ catalog_object_id: 'TAX-CT', scope: 'ORDER' }], 'the Confirm state Connecticut carries the CT tax');

  assert.equal(mails.length, 1);
  assert.deepEqual(mails[0].to, [BUYER]);
  assert.equal(mails[0].subject, 'Your custom order is confirmed');
  assert.equal(mails[0].text, [
    'Hi Casey,',
    'Good news! We can make your custom set.',
    'Price: $65.00, plus shipping and tax',
    'Ships by: January 15, 2099',
    `To save your spot, please pay within 48 hours: ${LINK_URL}`,
    'We start making your set once payment is received. Custom orders are final sale.',
    'With love,\nFrom Our Hand To Yours',
  ].join('\n\n'));
  assert.ok(mails[0].html?.includes(`<a href="${LINK_URL}"`) && mails[0].html.includes('Pay for my set</a>'), 'the html links "Pay for my set"');

  const row = savedOrder() as Record<string, unknown>;
  assert.equal(row.status, 'confirmed');
  assert.equal(row.price_cents, 6500);
  assert.equal(row.ship_by, '2099-01-15');
  assert.equal(row.payment_link_id, 'PL1');
  assert.equal(row.square_order_id, 'SQ-CUSTOM-1');
  assert.ok(typeof row.confirmed_at === 'number');
  assert.equal(JSON.parse(briefJson()).state, 'CT', 'the brief keeps the confirmed state as its code');
});

const briefJson = () => (sql.prepare(`SELECT brief_json FROM custom_orders WHERE id = 'FOTHY-CO-ABC'`).get() as { brief_json: string }).brief_json;

// Catches (#50): Confirm on an order with no ship-to state (the seeded brief has none) making a
// pay link, sending the email or saving anything when the studio leaves the State box empty or bad.
test('Confirm with no state, or one that is no state, is refused: no link, no email, nothing saved', async () => {
  const studio = await signIn(STUDIO_EMAIL);
  const before = { row: savedOrder(), brief: briefJson() };
  for (const state of ['', 'Conn']) {
    const r = await confirm(studio, '65.00', '2099-01-15', state);
    assert.equal(r.status, 400, `state ${JSON.stringify(state)}`);
    assert.ok(r.body.includes('Type the state we ship to, like CT or Connecticut. Nothing was confirmed or sent.'), r.body);
  }
  assert.equal(linkBodies.length, 0, 'no Square pay link');
  assert.equal(mails.length, 0, 'no email');
  assert.deepEqual({ row: savedOrder(), brief: briefJson() }, before);
});

// Catches (#50): a custom order shipped outside Connecticut charged the CT tax, or by Square's own tax rules.
test('Confirm with state New York makes a pay link with no tax and Square\'s tax rules off', async () => {
  const made = await confirm(await signIn(STUDIO_EMAIL), '65.00', '2099-01-15', 'NY');
  assert.equal(made.status, 200, made.body);
  assert.equal(linkBodies.length, 1);
  assert.equal(linkBodies[0].order.taxes, undefined, 'no tax on a New York order');
  assert.deepEqual(linkBodies[0].order.pricing_options, { auto_apply_taxes: false });
});

// Catches (#50): an empty SQUARE_CT_TAX_ID letting Confirm make a link with no tax on a CT order,
// or failing silently with no log line.
test('Confirm with SQUARE_CT_TAX_ID empty makes no link, sends nothing and logs the failure', async () => {
  env.SQUARE_CT_TAX_ID = '';
  const warned: unknown[][] = [];
  console.warn = (...args: unknown[]) => { warned.push(args); };
  const before = briefJson();
  const r = await confirm(await signIn(STUDIO_EMAIL));
  console.warn = () => {};
  assert.equal(r.status, 502);
  assert.ok(r.body.includes('Square could not make the pay link. Nothing was confirmed or sent; try again.'), r.body);
  assert.equal(linkBodies.length, 0, 'Square is not called');
  assert.equal(mails.length, 0, 'no email');
  assert.equal(briefJson(), before);
  assert.ok(warned.some(([tag, data]) => tag === 'custom_order.confirm.square_failed' && /SQUARE_CT_TAX_ID/.test(JSON.stringify(data))), JSON.stringify(warned));
});

// Catches (#50): a Square failure leaving the state the studio typed in the brief of an order not confirmed.
test('a Square failure on Confirm puts the brief back without the typed state', async () => {
  const studio = await signIn(STUDIO_EMAIL);
  const before = briefJson();
  const stubbed = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) =>
    String(input instanceof Request ? input.url : input).endsWith('/v2/online-checkout/payment-links')
      ? new Response('{"errors":[{"code":"BAD_REQUEST"}]}', { status: 400 })
      : stubbed(input, init)) as typeof fetch;
  try {
    assert.equal((await confirm(studio)).status, 502);
  } finally {
    globalThis.fetch = stubbed;
  }
  assert.equal(briefJson(), before);
  assert.equal((savedOrder() as { status: string }).status, 'in-progress');
});

// Catches: a second press (or a double click) making a second Square link and a second email.
test('a second Confirm on the same order makes no second link and sends no second email', async () => {
  const studio = await signIn(STUDIO_EMAIL);
  assert.equal((await confirm(studio)).status, 200);
  const again = await confirm(studio, '80.00', '2099-02-01');
  assert.equal(again.status, 409, again.body);
  assert.equal(linkBodies.length, 1);
  assert.equal(mails.length, 1);
  assert.equal((savedOrder() as { price_cents: number }).price_cents, 6500, 'the first price stands');
});

// Catches E1: the status dropdown setting a confirmed order back to In progress, which brought the
// Confirm form back and let a second press make a second live Square link and a second email.
test('a confirmed order set back to In progress gets no Confirm form and no second link or email', async () => {
  const studio = await signIn(STUDIO_EMAIL);
  const cookie = `__Host-csrf=fixedcsrftoken; __Host-session=${studio}`;
  assert.equal((await confirm(studio)).status, 200);
  const reset = await worker.fetch(new Request(`${ORIGIN}/admin/orders/FOTHY-CO-ABC/status`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _csrf: 'fixedcsrftoken', status: 'in-progress' }).toString(),
  }), env as never, ctx);
  assert.equal(reset.status, 303);
  const list = await (await worker.fetch(new Request(`${ORIGIN}/admin/orders`, { headers: { cookie } }), env as never, ctx)).text();
  assert.ok(list.includes('FOTHY-CO-ABC'), 'the order is listed');
  assert.ok(!list.includes('/admin/orders/FOTHY-CO-ABC/confirm'), 'no Confirm form on a confirmed order');
  const again = await confirm(studio, '80.00', '2099-02-01');
  assert.equal(again.status, 409, again.body);
  assert.equal(linkBodies.length, 1);
  assert.equal(mails.length, 1);
  assert.equal((savedOrder() as { payment_link_id: string }).payment_link_id, 'PL1', 'the first link stands');
});

/** A signed payment.updated for the confirmed order's Square order, each with a new event id as Square's repeats have. */
let eventSeq = 0;
async function paid() {
  squarePaid = true;
  const body = JSON.stringify({
    merchant_id: 'M1', type: 'payment.updated', event_id: `ev-${++eventSeq}`, created_at: '2026-12-25T17:02:11.000Z',
    data: { type: 'payment', id: 'PAY-1', object: { payment: {
      id: 'PAY-1', order_id: 'SQ-CUSTOM-1', status: 'COMPLETED', location_id: 'L1',
      total_money: { amount: 6890, currency: 'USD' }, buyer_email_address: BUYER,
      receipt_url: 'https://squareup.com/receipt/preview/PAY-1',
    } } },
  });
  const sig = createHmac('sha256', SIG_KEY).update(HOOK_URL + body).digest('base64');
  const res = await worker.fetch(new Request(HOOK_URL, {
    method: 'POST', body, headers: { 'content-type': 'application/json', 'x-square-hmacsha256-signature': sig },
  }), env as never, ctx);
  assert.equal(res.status, 200, await res.text());
}

// Catches: a paid confirmed custom order told the fixed 3 to 5 business days line instead of its ship-by
// date, an order left Confirmed with no paid_at on /admin/orders, and a repeated paid event emailing again.
test('a paid event for a confirmed order: one approved thank-you with the ship-by date, Paid with paid_at; a repeat sends nothing', async () => {
  const studio = await signIn(STUDIO_EMAIL);
  assert.equal((await confirm(studio)).status, 200);
  mails = [];

  await paid();
  assert.equal(mails.length, 1);
  assert.deepEqual(mails[0].to, [BUYER]);
  assert.equal(mails[0].subject, 'Thank you for your purchase');
  assert.equal(mails[0].text, [
    'Hi Casey,',
    'Thank you for your purchase! We received your payment and we are ready to start on your custom set.',
    'It ships by January 15, 2099. We will email your tracking number when it is on the way.',
    'With love,\nFrom Our Hand To Yours',
  ].join('\n\n'));
  assert.ok(!mails[0].html?.includes('3 to 5'), 'no fixed 3 to 5 business days line in the html');

  const row = sql.prepare(`SELECT status, paid_at FROM custom_orders WHERE id = 'FOTHY-CO-ABC'`).get() as { status: string; paid_at: number | null };
  assert.equal(row.status, 'paid');
  assert.ok(typeof row.paid_at === 'number', 'paid_at set');
  const cookie = `__Host-csrf=fixedcsrftoken; __Host-session=${studio}`;
  const list = await (await worker.fetch(new Request(`${ORIGIN}/admin/orders`, { headers: { cookie } }), env as never, ctx)).text();
  assert.ok(list.includes('<option value="paid" selected>Paid</option>'), 'the order shows Paid');
  assert.ok(list.includes('<dt>Paid</dt>'), 'the order shows when it was paid');

  await paid();
  assert.equal(mails.length, 1, 'a repeated paid event sends no second email');
  const after = sql.prepare(`SELECT paid_at FROM custom_orders WHERE id = 'FOTHY-CO-ABC'`).get() as { paid_at: number };
  assert.equal(after.paid_at, row.paid_at, 'a repeat leaves paid_at as it was');
});

// Catches: Confirm open to anyone but the studio, or a refusal that still saves, links or emails.
test('a signed-out visitor and a signed-in customer cannot confirm: nothing saved, no link, no email', async () => {
  const before = savedOrder();
  for (const [who, session] of [['signed out', null], ['customer', await signIn('customer@example.test')]] as const) {
    const res = await confirm(session);
    assert.equal(res.status, 404, `${who}: POST /admin/orders/FOTHY-CO-ABC/confirm`);
  }
  assert.deepEqual(savedOrder(), before);
  assert.equal(linkBodies.length, 0);
  assert.equal(mails.length, 0);
});

/** Confirmed at noon Eastern on Dec 25, 2026 (17:00 UTC), so its link is open until Dec 27, 12:00 PM EST. */
const CONFIRMED_SEC = Date.UTC(2026, 11, 25, 17, 0, 0) / 1000;
const HOUR = 3600_000;

/** The studio's Confirm, then confirmed_at moved to CONFIRMED_SEC so the sweep's clock is fixed; returns the studio session. */
async function confirmedOrder(): Promise<string> {
  const studio = await signIn(STUDIO_EMAIL);
  assert.equal((await confirm(studio)).status, 200);
  sql.prepare(`UPDATE custom_orders SET confirmed_at = ? WHERE id = 'FOTHY-CO-ABC'`).run(CONFIRMED_SEC);
  mails = [];
  return studio;
}

/** The Worker's hourly cron (src/index.ts scheduled(), '0 * * * *') at hours after the Confirm, its waitUntil jobs awaited. */
async function sweepAt(hours: number) {
  const jobs: Promise<unknown>[] = [];
  const cronCtx = { waitUntil: (p: Promise<unknown>) => jobs.push(p), passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
  await worker.scheduled!({ cron: '0 * * * *', scheduledTime: CONFIRMED_SEC * 1000 + hours * HOUR } as ScheduledController, env as never, cronCtx);
  await Promise.all(jobs);
}

function sweptOrder() {
  return sql.prepare(`SELECT status, reminded_at, closed_at FROM custom_orders WHERE id = 'FOTHY-CO-ABC'`).get() as { status: string; reminded_at: number | null; closed_at: number | null };
}

// Catches: the hourly cron not running the custom order sweep, no reminder 24 hours after Confirm, a
// reminder off the approved wording or without the link and its close time, and a second reminder the next hour.
test('the hourly cron 24 hours after Confirm sends one approved reminder; the next hour sends none', async () => {
  await confirmedOrder();
  await sweepAt(23);
  assert.equal(mails.length, 0, 'nothing before 24 hours');
  await sweepAt(24);
  assert.equal(mails.length, 1);
  assert.deepEqual(mails[0].to, [BUYER]);
  assert.equal(mails[0].reply_to, STUDIO_EMAIL, '"just reply" reaches the studio');
  assert.equal(mails[0].subject, 'Your custom set is waiting for you');
  assert.equal(mails[0].text, [
    'Hi Casey,',
    'A friendly reminder that your custom set is confirmed and waiting for payment.',
    `Your payment link is open until Dec 27, 2026 12:00 PM EST: ${LINK_URL}`,
    'Questions? Just reply to this email.',
    'With love,\nFrom Our Hand To Yours',
  ].join('\n\n'));
  assert.ok(mails[0].html?.includes(`<a href="${LINK_URL}"`) && mails[0].html.includes('Pay for my set</a>'), 'the html links "Pay for my set"');
  assert.equal(sweptOrder().status, 'confirmed');
  await sweepAt(25);
  assert.equal(mails.length, 1, 'no second reminder');
  assert.equal(linkDeletes, 0);
});

// Catches: an unpaid order left open past 48 hours, closed without deleting its Square link (so a late
// payment still goes through), not shown Closed, or a close email off the approved wording.
test('the sweep 48 hours after Confirm deletes the pay link once, shows Closed and sends one approved email', async () => {
  const studio = await confirmedOrder();
  await sweepAt(48);
  assert.equal(linkDeletes, 1);
  const row = sweptOrder();
  assert.equal(row.status, 'closed');
  assert.ok(typeof row.closed_at === 'number', 'closed_at set');
  assert.equal(mails.length, 1);
  assert.deepEqual(mails[0].to, [BUYER]);
  assert.equal(mails[0].subject, 'Your custom order has closed');
  assert.equal(mails[0].text, [
    'Hi Casey,',
    'We did not receive payment for your custom set, so the order has closed. You have not been charged.',
    'Still want it? Just reply to this email and we will check our schedule and send you a new link.',
    'With love,\nFrom Our Hand To Yours',
  ].join('\n\n'));
  const cookie = `__Host-csrf=fixedcsrftoken; __Host-session=${studio}`;
  const list = await (await worker.fetch(new Request(`${ORIGIN}/admin/orders`, { headers: { cookie } }), env as never, ctx)).text();
  assert.ok(list.includes('<option value="closed" selected>Closed</option>'), 'the order shows Closed');
  await sweepAt(49);
  assert.equal(linkDeletes, 1, 'a closed order is not swept again');
  assert.equal(mails.length, 1);
});

// Catches: the sweep reminding or closing an order Square reads as paid (the webhook not yet arrived).
test('a confirmed order whose Square order reads as paid is not reminded or closed', async () => {
  await confirmedOrder();
  squarePaid = true;
  await sweepAt(24);
  await sweepAt(48);
  assert.equal(mails.length, 0);
  assert.equal(linkDeletes, 0);
  assert.deepEqual({ ...sweptOrder() }, { status: 'confirmed', reminded_at: null, closed_at: null });
});

// Catches: an order shown Closed (and the buyer told so) while Square still takes payment on its link,
// and a refusal the studio never hears of.
test('when Square refuses the link delete the order stays open and the studio is emailed', async () => {
  await confirmedOrder();
  deleteStatus = 400;
  await sweepAt(48);
  assert.equal(linkDeletes, 1);
  assert.deepEqual({ ...sweptOrder() }, { status: 'confirmed', reminded_at: null, closed_at: null });
  assert.equal(mails.length, 1, 'only the studio is emailed');
  assert.deepEqual(mails[0].to, [STUDIO_EMAIL]);
  assert.equal(mails[0].subject, 'Custom order FOTHY-CO-ABC could not be closed');
});

// Catches E1: after the studio deletes a refused link in Square by hand, the next DELETE's 404 read as
// another refusal, so the order never closed and the studio got the same alert every hour.
test('a link already gone from Square (404 on delete) closes the order with no studio alert', async () => {
  await confirmedOrder();
  deleteStatus = 404;
  await sweepAt(49);
  assert.equal(sweptOrder().status, 'closed');
  assert.equal(mails.length, 1);
  assert.deepEqual(mails[0].to, [BUYER]);
  assert.equal(mails[0].subject, 'Your custom order has closed');
});

// Catches E2: a confirmed order the status dropdown set back to In progress skipped by the sweep, so its
// Square link stayed live past 48 hours and the order could never be confirmed again.
test('a confirmed order set back to In progress is still reminded at 24 hours and closed at 48', async () => {
  await confirmedOrder();
  sql.prepare(`UPDATE custom_orders SET status = 'in-progress' WHERE id = 'FOTHY-CO-ABC'`).run();
  await sweepAt(24);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].subject, 'Your custom set is waiting for you');
  await sweepAt(48);
  assert.equal(linkDeletes, 1);
  assert.equal(sweptOrder().status, 'closed');
  assert.equal(mails[1]?.subject, 'Your custom order has closed');
});

// Catches: a closed order with no Confirm form, or a second Confirm refused or reusing the deleted link.
test('the studio can confirm a closed order again, which makes a new payment link', async () => {
  const studio = await confirmedOrder();
  await sweepAt(48);
  assert.equal(sweptOrder().status, 'closed');
  const cookie = `__Host-csrf=fixedcsrftoken; __Host-session=${studio}`;
  const list = await (await worker.fetch(new Request(`${ORIGIN}/admin/orders`, { headers: { cookie } }), env as never, ctx)).text();
  assert.ok(list.includes('/admin/orders/FOTHY-CO-ABC/confirm'), 'a closed order has the Confirm form');
  mails = [];
  const again = await confirm(studio, '70.00', '2099-02-01');
  assert.equal(again.status, 200, again.body);
  assert.equal(linkBodies.length, 2, 'a new payment link');
  assert.equal(mails.length, 1);
  assert.equal(mails[0].subject, 'Your custom order is confirmed');
  const row = sql.prepare(`SELECT status, price_cents, confirmed_at, reminded_at, closed_at FROM custom_orders WHERE id = 'FOTHY-CO-ABC'`).get() as Record<string, unknown>;
  assert.equal(row.status, 'confirmed');
  assert.equal(row.price_cents, 7000);
  assert.ok(Number(row.confirmed_at) > CONFIRMED_SEC, 'a new confirmed_at starts a new 48 hours');
  assert.equal(row.closed_at, null);
  assert.equal(row.reminded_at, null);
  assert.equal((await confirm(studio, '80.00', '2099-02-01')).status, 409, 'a second press on the reopened order makes no third link');
  assert.equal(linkBodies.length, 2);
});
