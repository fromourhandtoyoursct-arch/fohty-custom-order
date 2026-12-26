// The Turnstile check as the real routes run it: /custom-order and /subscriptions
// (contact). The .tsx routes use extensionless imports Node cannot load, so they are
// bundled once with esbuild (installed with wrangler) and driven with app.request().
// The same bundle also checks the custom order quote-request wording (page, thanks
// page, studio email), the customer's approved thank-you email and the turnaround line, that /subscriptions has no "Subscribe directly" panel, that a
// contact submission is saved in D1 before the studio email, and the gift forms' buyer
// email (form field, its refusal, and the Square payment link body) and the started
// gift's D1 row.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { memoryDb } from './helpers/memory-db.ts';
import { signedIn } from './helpers/signed-in.ts';

type App = { request: (path: string, init: RequestInit, env: object, ctx: object) => Promise<Response> };
let customOrder: App;
let subs: App;
/** The INVALID_EMAIL constant subscriptions.tsx exports for both invalid-email banners. */
let subsInvalidEmail: unknown;

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const RESEND = 'https://api.resend.com/emails';
let siteverifyReply = { success: false };
let fetched: string[] = [];
/** The Resend payloads (subject, html) the last call sent. */
let mails: { to: string[]; subject: string; html: string; text?: string }[] = [];
/** When set, Square's catalog list returns one subscription plan with one variation. */
let squarePlans = false;
/** The request bodies the last call sent to Square's payment-links endpoint. */
let squareLinks: Record<string, any>[] = [];
const PAY_URL = 'https://square.link/u/pay1';
/** The order id Square's payment-links reply gives for the link. */
const PAY_ORDER = 'SQGIFTORDER1';
const PLAN_OBJECTS: Record<string, object[]> = {
  SUBSCRIPTION_PLAN: [{ id: 'P1', type: 'SUBSCRIPTION_PLAN', subscription_plan_data: { name: 'Classic Plan' } }],
  SUBSCRIPTION_PLAN_VARIATION: [{
    id: 'V1', type: 'SUBSCRIPTION_PLAN_VARIATION',
    subscription_plan_variation_data: { name: 'Monthly', subscription_plan_id: 'P1', phases: [{ cadence: 'MONTHLY', recurring_price_money: { amount: 4000, currency: 'USD' } }] },
  }],
};
const realFetch = globalThis.fetch;
const realWarn = console.warn;

before(async () => {
  const out = await build({
    entryPoints: ['src/routes/custom-order.tsx', 'src/routes/subscriptions.tsx'],
    bundle: true, format: 'esm', platform: 'node', write: false, outdir: 'out', logLevel: 'silent',
  });
  const load = async (name: string) => {
    const file = out.outputFiles.find((f) => f.path.endsWith(`${name}.js`));
    assert.ok(file, `no bundle for ${name}`);
    return await import(`data:text/javascript;base64,${Buffer.from(file.text).toString('base64')}`);
  };
  customOrder = signedIn((await load('custom-order')).default as App);
  const subsModule = await load('subscriptions');
  subs = subsModule.default as App;
  subsInvalidEmail = subsModule.INVALID_EMAIL;
  console.warn = () => {};
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    fetched.push(url);
    if (url === SITEVERIFY) return Response.json(siteverifyReply);
    if (url === RESEND) {
      mails.push(JSON.parse(String(init?.body ?? '{}')));
      return Response.json({ id: 'e1' });
    }
    const list = new URL(url);
    if (squarePlans && list.pathname === '/v2/catalog/list') {
      return Response.json({ objects: PLAN_OBJECTS[list.searchParams.get('types') ?? ''] ?? [] });
    }
    if (list.pathname === '/v2/online-checkout/payment-links') {
      squareLinks.push(JSON.parse(String(init?.body ?? '{}')));
      return Response.json({ payment_link: { url: PAY_URL, order_id: PAY_ORDER } });
    }
    // 404, not 5xx: squareFetch retries 5xx with backoff (any unstubbed Square call).
    return new Response('not stubbed', { status: 404 });
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
  console.warn = realWarn;
});

/** One request against a route with a recording D1 (or the given one) and execution context. */
async function call(app: App, path: string, init: RequestInit, keys: { site?: string; secret?: string }, db?: D1Database) {
  fetched = [];
  mails = [];
  squareLinks = [];
  const sql: string[] = [];
  const stmt = (q: string) => {
    const s = { bind: () => s, run: async () => { sql.push(q); return {}; }, first: async () => null, all: async () => ({ results: [] }) };
    return s;
  };
  const kv = { get: async () => null, put: async () => undefined, delete: async () => undefined };
  const env = {
    DB: db ?? { prepare: stmt }, CACHE: kv, SESSIONS: kv, SITE_ORIGIN: 'https://example.test',
    EMAIL_FROM: 'noreply@example.test', EMAIL_FROM_NAME: 'Test', RESEND_API_KEY: 'k',
    SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't',
    TURNSTILE_SITE_KEY: keys.site, TURNSTILE_SECRET: keys.secret,
  };
  const pending: Promise<unknown>[] = [];
  const res = await app.request(path, init, env, { waitUntil: (p: Promise<unknown>) => pending.push(p), passThroughOnException() {} });
  await Promise.all(pending);
  return {
    res,
    saved: sql.some((q) => q.includes('INSERT INTO custom_orders')),
    emails: fetched.filter((u) => u === RESEND).length,
    verified: fetched.includes(SITEVERIFY),
  };
}

function post(fields: Record<string, string>): RequestInit {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  return { method: 'POST', body };
}
const ORDER = { firstName: 'Ana', lastName: 'B', email: 'ana@example.test', state: 'CT' };
const CONTACT = { name: 'Ana', email: 'ana@example.test', message: 'Hello' };

// Catches: the widget missing from either form with a site key, or shown with none;
// and the widget markup dropping the /js/turnstile-guard.js tag (E2: a no-token
// contact submit would then reach the server and lose the typed message).
test('both forms render the widget only when TURNSTILE_SITE_KEY is set', async () => {
  for (const [app, path] of [[() => customOrder, '/'], [() => subs, '/']] as const) {
    const on = await (await call(app(), path, {}, { site: 'site-1' })).res.text();
    assert.match(on, /class="cf-turnstile" data-sitekey="site-1"/, `GET ${path} with key`);
    assert.match(on, /data-turnstile-error hidden/, `GET ${path} with key`);
    assert.match(on, /<script src="\/js\/turnstile-guard\.js" defer><\/script>/, `GET ${path} with key`);
    const off = await (await call(app(), path, {}, {})).res.text();
    assert.doesNotMatch(off, /cf-turnstile/, `GET ${path} without key`);
    assert.doesNotMatch(off, /turnstile-guard/, `GET ${path} without key`);
  }
});

// Catches: the custom order route dropping the check, or running it after the save/emails.
test('custom order, secret set, invalid token: refused, nothing saved or emailed', async () => {
  siteverifyReply = { success: false };
  const r = await call(customOrder, '/submit', post({ ...ORDER, 'cf-turnstile-response': 'bad' }), { secret: 's' });
  assert.equal(r.res.headers.get('location'), '/custom-order?error=bot_check#co-form');
  assert.deepEqual({ verified: r.verified, saved: r.saved, emails: r.emails }, { verified: true, saved: false, emails: 0 });
});

// Catches: the check refusing a real customer whose token Siteverify accepts.
test('custom order, secret set, valid token: saved and both emails sent', async () => {
  siteverifyReply = { success: true };
  const r = await call(customOrder, '/submit', post({ ...ORDER, 'cf-turnstile-response': 'good' }), { secret: 's' });
  assert.equal(r.res.headers.get('location'), '/custom-order/thanks');
  assert.deepEqual({ saved: r.saved, emails: r.emails }, { saved: true, emails: 2 });
});

// Catches: the custom order form breaking in local/preview builds with no keys.
test('custom order, no keys: saved and emailed as before, no Siteverify call', async () => {
  const r = await call(customOrder, '/submit', post(ORDER), {});
  assert.equal(r.res.headers.get('location'), '/custom-order/thanks');
  assert.deepEqual({ verified: r.verified, saved: r.saved, emails: r.emails }, { verified: false, saved: true, emails: 2 });
});

// Catches: the contact route dropping the check, or running it after the email.
test('contact, secret set, no token: refused and not emailed', async () => {
  const r = await call(subs, '/contact', post(CONTACT), { site: 'site-1', secret: 's' });
  assert.equal(r.res.headers.get('location'), '/subscriptions?contact=bot_check#contact');
  assert.equal(r.emails, 0);
});

// Catches: the contact form breaking in local/preview builds with no keys.
test('contact, no keys: emailed as before', async () => {
  const r = await call(subs, '/contact', post(CONTACT), {});
  assert.equal(r.res.headers.get('location'), '/subscriptions?contact=sent#contact');
  assert.deepEqual({ verified: r.verified, emails: r.emails }, { verified: false, emails: 1 });
});

// Catches: a contact submission emailed but never saved (#8 D3), or saved only after
// the studio email goes out, so a mail failure would lose it.
test('contact: the submission is saved in D1 with its fields before the studio email', async () => {
  const { sql, db } = memoryDb();
  const count = () => Number((sql.prepare(`SELECT COUNT(*) AS n FROM contact_messages`).get() as { n: number }).n);
  const stubbed = globalThis.fetch;
  let rowsAtEmail = -1;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input instanceof Request ? input.url : input) === RESEND) rowsAtEmail = count();
    return stubbed(input, init);
  }) as typeof fetch;
  try {
    const r = await call(subs, '/contact', post({ ...CONTACT, message: '  Line one\nLine two  ' }), {}, db);
    assert.equal(r.res.headers.get('location'), '/subscriptions?contact=sent#contact');
    assert.equal(r.emails, 1);
  } finally {
    globalThis.fetch = stubbed;
  }
  assert.equal(rowsAtEmail, 1, 'the row exists when the studio email is sent');
  const rows = sql.prepare(`SELECT name, email, message FROM contact_messages`).all();
  // Form encoding sends the newline as CRLF, as a browser does; the trim is the handler's.
  assert.deepEqual(rows.map((row) => ({ ...row })), [{ name: 'Ana', email: 'ana@example.test', message: 'Line one\r\nLine two' }]);
});

/** The page's own <main>, without the layout (whose cart drawer holds an em dash placeholder). */
const pageSection = (body: string) => body.slice(body.indexOf('<main>'), body.indexOf('</main>'));
const QUOTE = /quote/i;
const PRICE = /reply[^.]*with a price/i;
const NO_PAYMENT = /no payment/i;

// Catches: /custom-order and its thanks page reading as a placed order (#5 D4) instead
// of a quote request with the price to follow and nothing charged; and an em dash in them.
test('custom order page and thanks page read as a quote request', async () => {
  for (const path of ['/', '/thanks']) {
    const page = pageSection(await (await call(customOrder, path, {}, {})).res.text());
    assert.match(page, QUOTE, `GET ${path}`);
    assert.match(page, PRICE, `GET ${path}`);
    assert.match(page, NO_PAYMENT, `GET ${path}`);
    assert.doesNotMatch(page, /—/, `GET ${path} has an em dash`);
  }
});

// Catches: the form or its thanks page missing the owner's approved turnaround line (#26),
// so a custom order buyer is not told the ship date depends on the design.
test('custom order page and thanks page show the turnaround line', async () => {
  for (const path of ['/', '/thanks']) {
    const page = pageSection(await (await call(customOrder, path, {}, {})).res.text());
    assert.ok(page.includes('Custom orders have different turnaround times based on how detailed the design is. We will confirm your ship date by email.'), `GET ${path}`);
  }
});

// Catches: the thanks page and the thank-you email disagreeing on whether the order is
// confirmed or when the confirmation email comes (the page once said "shortly"). The
// sentences are read from the email the form sends, so an edit to either side fails here.
test('custom order thanks page repeats the email\'s not-confirmed and confirmation sentences', async () => {
  await call(customOrder, '/submit', post(ORDER), {});
  const text = mails.find((x) => x.to.includes(ORDER.email))?.text ?? '';
  const notConfirmed = /Your order is not confirmed yet\./.exec(text)?.[0];
  const confirmation = /You will get a confirmation email [^.]*\./.exec(text)?.[0];
  assert.ok(notConfirmed && confirmation, `email lacks the sentences: ${text}`);
  const page = pageSection(await (await call(customOrder, '/thanks', {}, {})).res.text());
  assert.ok(page.includes(`${notConfirmed} ${confirmation}`), page);
  assert.doesNotMatch(page, /confirmation email shortly/);
});

// Catches: the studio email still calling it an order brief with no price to follow, or
// its body dropping the quote wording or the no-payment sentence.
test('custom order submit: the studio email reads as a quote request', async () => {
  await call(customOrder, '/submit', post(ORDER), {});
  assert.equal(mails.length, 2);
  const m = mails.find((x) => !x.to.includes(ORDER.email))!;
  assert.match(m.subject, QUOTE, `subject: ${m.subject}`);
  assert.match(m.html, QUOTE, `email: ${m.subject}`);
  assert.match(m.html, PRICE, `email: ${m.subject}`);
  assert.match(m.html, NO_PAYMENT, `email: ${m.subject}`);
  assert.doesNotMatch(m.subject + m.html, /—/, `email: ${m.subject} has an em dash`);
});

// Catches: the customer still getting the old "We received your quote request" email, or
// the thank-you drifting from the owner's approved words (#26): the not-confirmed line, the
// turnaround line, the request number or the sign-off missing or reworded.
test('custom order submit: the customer gets the approved thank-you email word for word', async () => {
  await call(customOrder, '/submit', post(ORDER), {});
  const m = mails.find((x) => x.to.includes(ORDER.email))!;
  assert.equal(m.subject, 'Thank you for your custom order request');
  const ref = /Your request number is (FOTHY-CO-\w+)\./.exec(m.text ?? '')?.[1];
  assert.ok(ref, `no request number in: ${m.text}`);
  const approved = [
    'Hi Ana,',
    'Thank you for your custom order request! We are so excited to look at your design.',
    'Your order is not confirmed yet. Each custom set is made by hand, so we first check that we can make your design in time for you. You will get a confirmation email from us within 1 to 2 business days with your price and ship date.',
    'Custom orders have different turnaround times based on how detailed the design is.',
    `No payment has been taken. Your request number is ${ref}.`,
  ];
  // This env has no photo bucket: the body is still exactly the approved lines, nothing added.
  assert.equal(m.text, [...approved, 'With love,', 'From Our Hand To Yours'].join('\n'));
  // The HTML body shows the same lines, in order, with the same sign-off.
  const htmlLines = [...m.html.matchAll(/<p [^>]*>([\s\S]*?)<\/p>/g)].map((x) => x[1].replace(/&amp;/g, '&'));
  assert.deepEqual(htmlLines, [...approved, 'With love,<br>From Our Hand To Yours']);
});

// Catches: the "Skip the quiz? Subscribe directly" panel rendering when Square has plans
// (#5 D5), and the "I Know What I Want" card not saying it is a quote request.
test('subscriptions page: no Subscribe directly panel, quote wording on the custom card', async () => {
  squarePlans = true;
  try {
    const body = await (await call(subs, '/', {}, {})).res.text();
    assert.doesNotMatch(body, /Subscribe directly|subs-direct|plan_variation_id/);
    const card = body.slice(body.indexOf('data-subs-path="hands-on"'), body.indexOf('data-subs-path="hands-off"'));
    assert.match(card, /I Know What I Want/);
    assert.match(card, QUOTE);
    assert.match(card, PRICE);
    assert.match(card, NO_PAYMENT);
  } finally {
    squarePlans = false;
  }
});

// Catches: "Press-On Club" in the /subscriptions description, "Hands-on"/"Hands-off"
// labels on the experience cards, and em dashes in the page the customer reads.
test('subscriptions page: no Press-On Club, no hands labels, no em dash', async () => {
  const body = await (await call(subs, '/', {}, {})).res.text();
  const desc = body.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? '';
  assert.doesNotMatch(body, /Press-On Club|Hands-on|Hands-off/);
  assert.deepEqual([...body.matchAll(/subs-path-eyebrow">([^<]*)</g)].map((m) => m[1]), ['Your design', 'Our pick']);
  assert.doesNotMatch(desc + body.slice(body.indexOf('<main>'), body.indexOf('</main>')), /—/, 'description or page body');
});

// Catches (#51): the Shipping section still promising ready-made sets in 1 to 2 business days, or
// Rush "next business day", instead of the Ready to ship and Made to order timing.
test('subscriptions page: the Shipping section has the Ready to ship and Made to order timing', async () => {
  const body = await (await call(subs, '/', {}, {})).res.text();
  const shipping = body.slice(body.indexOf('id="shipping"'), body.indexOf('id="returns"'));
  assert.ok(shipping.includes('<p>Ships in 1 to 2 business days, priority delivery.</p>'), shipping);
  assert.ok(shipping.includes('Sets marked Ready to ship leave in 2 to 3 business days. Sets made to order leave in 3 to 5 business days. Rush orders leave in 1 to 2 business days.'), shipping);
  assert.doesNotMatch(shipping, /next business day|ship within 1 to 2/i);
});

// Catches (#51 follow-up): the Standard card not showing the module's delivery line, word for word.
test('subscriptions page: the Standard card shows the shipping-timing delivery line', async () => {
  const { STANDARD_DELIVERY } = await import('../src/lib/shipping-timing.ts');
  const body = await (await call(subs, '/', {}, {})).res.text();
  const standard = body.slice(body.indexOf('<h4>Standard Shipping</h4>'), body.indexOf('<h4>Rush Shipping</h4>'));
  assert.ok(standard.includes(`<p>${STANDARD_DELIVERY}</p>`), standard);
});

// Catches: an em dash back in the gift `sent` and `checkout_failed` banners or the
// contact `sent` banner, which the plain `/` load above never renders.
test('subscriptions page: gift and contact banners have no em dash', async () => {
  const banners = async (query: string) => {
    const body = await (await call(subs, `/?${query}`, {}, {})).res.text();
    // div only: the contact form's hidden bot-check error is a <p> with the same class.
    return [...body.matchAll(/<div class="subs-contact-banner [^"]*"[^>]*>([^<]*)</g)].map((m) => m[1]);
  };
  const sent = await banners('gift=sent&contact=sent');
  assert.equal(sent.length, 2, `gift=sent&contact=sent banners: ${JSON.stringify(sent)}`);
  const failed = await banners('gift=checkout_failed');
  assert.equal(failed.length, 1, `gift=checkout_failed banners: ${JSON.stringify(failed)}`);
  for (const text of [...sent, ...failed]) assert.doesNotMatch(text, /—/, text);
});

const GIFT = { kind: 'set', sender_name: 'Ana', sender_email: 'ana@example.test', recipient_name: 'Bea', recipient_email: 'bea@example.test' };

// Catches (#21 D1): either gift form without a required "Your Email *" input, or with it
// placed anywhere but right under "Your Name *".
test('subscriptions page: both gift forms ask for the buyer email under Your Name', async () => {
  const body = await (await call(subs, '/', {}, {})).res.text();
  for (const kind of ['set', 'subscription']) {
    const form = body.slice(body.indexOf(`data-gift-card="${kind}"`), body.indexOf('</form>', body.indexOf(`data-gift-card="${kind}"`)));
    const labels = [...form.matchAll(/<label for="[^"]*">([^<]*)</g)].map((m) => m[1]);
    assert.deepEqual(labels.slice(0, 2), ['Your Name *', 'Your Email *'], `${kind} form labels`);
    assert.match(form, new RegExp(`<label for="gift-${kind}-semail">Your Email \\*</label>\\s*<input id="gift-${kind}-semail" name="sender_email" type="email" required`), `${kind} form input`);
  }
});

// Catches (#21 D1): a gift started with no or a malformed buyer email reaching Square,
// and the refusal banner not matching the contact form's inline wording.
test('gift purchase: missing or invalid buyer email is refused before Square, with the inline error', async () => {
  const missing = await call(subs, '/gift', post({ ...GIFT, sender_email: '' }), {});
  assert.equal(missing.res.headers.get('location'), '/subscriptions?gift=missing#gift');
  const bad = await call(subs, '/gift', post({ ...GIFT, sender_email: 'ana@example' }), {});
  assert.equal(bad.res.headers.get('location'), '/subscriptions?gift=invalid_buyer_email#gift');
  assert.equal(squareLinks.length, 0, 'no payment link for a refused gift');
  // The banner text is escaped HTML: hono writes the apostrophe as &#39;.
  const errBanner = async (query: string) => (await (await call(subs, `/?${query}`, {}, {})).res.text())
    .match(/<div class="subs-contact-banner subs-contact-banner-err"[^>]*>([^<]*)</)?.[1]?.replace(/&#39;/g, "'");
  const banner = await errBanner('gift=invalid_buyer_email');
  assert.equal(banner, "That email address doesn't look right. Please double-check it.");
  // Catches (#0 F1): either invalid-email banner typing its own copy of the sentence rather
  // than rendering the one exported INVALID_EMAIL, so an edit to one leaves the other different.
  assert.equal(subsInvalidEmail, banner, 'INVALID_EMAIL holds the shared wording');
  assert.equal(await errBanner('contact=invalid_email'), subsInvalidEmail, 'contact invalid_email banner');
  const missingBanner = (await (await call(subs, '/?gift=missing', {}, {})).res.text())
    .match(/<div class="subs-contact-banner subs-contact-banner-err"[^>]*>([^<]*)</)?.[1];
  assert.equal(missingBanner, "Please fill in your name, your email, the recipient's name, and their email.");
});

// Catches (#45 D3): the always-ask shipping address of set checkouts spreading to gift
// purchases, so a gift buyer is asked for an address a digital gift card never uses.
test('gift purchase: the Square link does not ask for a shipping address', async () => {
  await call(subs, '/gift', post(GIFT), {});
  assert.equal(squareLinks.length, 1);
  assert.equal(squareLinks[0].checkout_options.ask_for_shipping_address, false);
});

// Catches (#50 D3): the ship-to state tax of sets spreading to gift purchases (a gift card
// carries no tax): no CT tax on the order and Square's own tax rules not turned on.
test('gift purchase: the Square link carries no tax', async () => {
  await call(subs, '/gift', post(GIFT), {});
  assert.equal(squareLinks.length, 1);
  assert.equal(squareLinks[0].order.taxes, undefined);
  assert.notEqual(squareLinks[0].order.pricing_options?.auto_apply_taxes, true);
});

// Catches (#21 D4): the Square order dropping gift_sender_email from its metadata, or the
// payment page not prefilled with the buyer's email (left undefined as before).
test('gift purchase: Square payment link carries the buyer email in metadata and prefill', async () => {
  const r = await call(subs, '/gift', post({ ...GIFT, sender_email: '  ana@example.test ' }), {});
  assert.equal(r.res.headers.get('location'), PAY_URL);
  assert.equal(squareLinks.length, 1);
  assert.equal(squareLinks[0].order.metadata.gift_sender_email, 'ana@example.test');
  assert.equal(squareLinks[0].order.metadata.gift_recipient_email, 'bea@example.test');
  assert.deepEqual(squareLinks[0].pre_populated_data, { buyer_email: 'ana@example.test' });
});

// Catches (#21 D2): a started gift leaving no D1 row, so the studio cannot see an unpaid
// gift or who started it; or the row missing the buyer email, the pay link or Square's order id;
// or a new gift already marked reminded (reminder_sent_at set), so the cron never sends it.
test('gift purchase: the started gift is saved in D1 as link_created with buyer, recipient, amount and link', async () => {
  const { sql, db } = memoryDb();
  const start = Math.floor(Date.now() / 1000);
  const r = await call(subs, '/gift', post({ ...GIFT, kind: 'subscription' }), {}, db);
  assert.equal(r.res.headers.get('location'), PAY_URL);
  const rows = sql.prepare(`SELECT * FROM gift_purchases`).all();
  assert.equal(rows.length, 1);
  const { created_at, paid_at, ...row } = rows[0] as Record<string, unknown>;
  assert.deepEqual({ ...row }, {
    id: squareLinks[0].order.reference_id, square_order_id: PAY_ORDER, gift_kind: 'gift_subscription',
    sender_name: 'Ana', sender_email: 'ana@example.test', recipient_name: 'Bea', recipient_email: 'bea@example.test',
    amount_cents: 12000, payment_link_url: PAY_URL, status: 'link_created', reminder_sent_at: null,
  });
  assert.ok(Number(created_at) >= start && Number(created_at) <= Math.floor(Date.now() / 1000) + 1, `created_at ${created_at}`);
  assert.equal(paid_at, null);
});
