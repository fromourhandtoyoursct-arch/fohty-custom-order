// The style quiz route as it runs: tier from the answers (not ?plan=), Place Order
// making a Square payment link (plan total plus shipping) after saving the answers in
// D1, the error messages, the checkout fine print and the total label. The .tsx route
// uses extensionless imports Node cannot load, so it is bundled once with esbuild
// (installed with wrangler) and driven with app.request(), over the in-memory D1.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import { addUser, memoryDb } from './helpers/memory-db.ts';
import { signedIn } from './helpers/signed-in.ts';

type App = { request: (path: string, init: RequestInit, env: object, ctx: object) => Promise<Response> };
let quiz: App;

const realFetch = globalThis.fetch;
const realWarn = console.warn;
const realLog = console.log;
const RESEND = 'https://api.resend.com/emails';
const LINK = '/v2/online-checkout/payment-links';

/** Square payment link bodies and email sends of the last call(). */
let links: { order: { reference_id: string; line_items: Record<string, unknown>[]; metadata: Record<string, string>; pricing_options?: object }; checkout_options: { redirect_url: string } }[] = [];
let mails: unknown[] = [];
/** When set, Square refuses the payment link with this status and error code. */
let squareFails: { status: number; code: string } | null = null;
/** The style_quiz_orders rows as they were when Square was called. */
let rowsAtLink: unknown[] = [];
let sqlNow: ReturnType<typeof memoryDb>['sql'];

before(async () => {
  const out = await build({
    entryPoints: ['src/routes/style-quiz.tsx'],
    bundle: true, format: 'esm', platform: 'node', write: false, outdir: 'out', logLevel: 'silent',
  });
  // Signed in: the quiz is behind requireAuth (sign-in itself: test/account-required.test.ts).
  quiz = signedIn((await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`)).default as App);
  console.warn = () => {};
  console.log = () => {};
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === RESEND) { mails.push(JSON.parse(String(init?.body ?? '{}'))); return Response.json({ id: 'e1' }); }
    if (new URL(url).pathname === LINK) {
      rowsAtLink = sqlNow.prepare(`SELECT * FROM style_quiz_orders`).all();
      links.push(JSON.parse(String(init?.body)));
      // 400, not 5xx: squareFetch retries 5xx with backoff.
      if (squareFails) return Response.json({ errors: [{ category: 'INVALID_REQUEST_ERROR', code: squareFails.code }] }, { status: squareFails.status });
      return Response.json({ payment_link: { id: 'PL1', url: 'https://square.link/u/PL1', order_id: 'SQORD1', created_at: 'now' } });
    }
    return new Response('not stubbed', { status: 404 });
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
  console.warn = realWarn;
  console.log = realLog;
});

/** One request with a fresh in-memory D1; returns the response and the database. */
async function call(path: string, init: RequestInit = {}) {
  links = [];
  mails = [];
  rowsAtLink = [];
  const { sql, db } = memoryDb();
  addUser(sql, 'ana@example.test'); // the signed-in account (signedIn's id 1)
  sqlNow = sql;
  const kv = { get: async () => null, put: async () => undefined, delete: async () => undefined };
  const env = {
    DB: db, CACHE: kv, SESSIONS: kv, SITE_ORIGIN: 'https://example.test',
    EMAIL_FROM: 'noreply@example.test', EMAIL_FROM_NAME: 'Test', RESEND_API_KEY: 'k',
    SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't', SQUARE_LOCATION_ID: 'L1',
  };
  const pending: Promise<unknown>[] = [];
  const res = await quiz.request(path, init, env, { waitUntil: (p: Promise<unknown>) => pending.push(p), passThroughOnException() {} });
  await Promise.all(pending);
  return Object.assign(res, { sql });
}

function post(fields: Record<string, string>, headers: Record<string, string> = {}): RequestInit {
  const body = new FormData();
  const base = {
    email: 'ana@example.test', first: 'Ana', last: 'B', commitment: '3', shape: 'Almond', length: 'Short', colors: 'pinks',
    street: '12 Elm St', city: 'Hartford', state: 'ct', zip: '06103',
  };
  for (const [k, v] of Object.entries({ ...base, ...fields })) body.set(k, v);
  return { method: 'POST', body, headers };
}

// Catches: the order tier taken from the `plan` field (?plan=) instead of the answers.
test('submit: bold design is Luxe and solid or simple is Classic, whatever plan says', async () => {
  const cases: [Record<string, string>, string, number][] = [
    [{ plan: 'classic', type: 'design', design: 'bold', scope: 'all' }, 'luxe', 15000],
    [{ plan: 'luxe', type: 'design', design: 'simple', scope: 'accent' }, 'classic', 12000],
    [{ plan: 'luxe', type: 'solid', tone: 'bright' }, 'classic', 12000],
  ];
  for (const [fields, want, cents] of cases) {
    await call('/submit', post(fields));
    assert.equal(links.length, 1, JSON.stringify(fields));
    assert.deepEqual(links[0].order.line_items[0].base_price_money, { amount: cents, currency: 'USD' }, JSON.stringify(fields));
    assert.equal(links[0].checkout_options.redirect_url, `https://example.test/style-quiz/thanks?plan=${want}`, JSON.stringify(fields));
  }
});

// Catches: Place Order only sending emails (#5): no Square link, wrong plan total or
// shipping, nothing in D1, or the answers and order id saved only after the redirect.
test('submit: Luxe 6 months with Rush pays $270 + $14.99 on Square; answers and order id saved; no email', async () => {
  const res = await call('/submit', post({ type: 'design', design: 'bold', scope: 'all', commitment: '6', shipping: 'rush' }));
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), 'https://square.link/u/PL1');
  const items = links[0].order.line_items;
  assert.deepEqual(items.map((l) => [l.name, (l.base_price_money as { amount: number }).amount]),
    [["Nail Tech's Pick: Luxe Plan, 6 months", 27000], ['Rush Shipping', 1499]]);
  assert.deepEqual(links[0].order.pricing_options, { auto_apply_taxes: true }, 'Square adds the tax');
  const ref = links[0].order.reference_id;
  assert.equal(rowsAtLink.length, 1, 'the answers are saved before Square is called');
  const row = res.sql.prepare(`SELECT * FROM style_quiz_orders`).get() as Record<string, string | number>;
  assert.equal(row.square_order_id, 'SQORD1');
  assert.equal(row.status, 'link_created');
  assert.equal(row.amount_cents, 28499);
  assert.equal(row.email, 'ana@example.test');
  assert.equal(JSON.parse(String(row.answers_json)).design, 'bold');
  const attempt = res.sql.prepare(`SELECT cart_id, square_order_id FROM checkout_attempts WHERE idempotency_key = ?`).get(ref) as Record<string, string>;
  assert.deepEqual({ ...attempt }, { cart_id: `quiz:${row.id}`, square_order_id: 'SQORD1' }, 'the payment webhook finds the quiz order by its claim');
  assert.equal(mails.length, 0, 'emails wait for the payment webhook');
});

// Catches: a Square failure sending the customer off the quiz (answers lost) or
// telling them the order is placed.
test('submit: Square failure answers the page script with an error, the row marked failed', async () => {
  squareFails = { status: 400, code: 'BAD_REQUEST' };
  try {
    const res = await call('/submit', post({ type: 'solid', tone: 'neutral' }, { accept: 'application/json' }));
    assert.equal(res.status, 502);
    const body = await res.json() as { error: string };
    assert.match(body.error, /could not open the payment page/i);
    assert.doesNotMatch(body.error, /placed|received|confirmed/i);
    assert.equal((res.sql.prepare(`SELECT status FROM style_quiz_orders`).get() as { status: string }).status, 'link_failed');
    assert.equal(mails.length, 0);
  } finally {
    squareFails = null;
  }
});

// Catches: the script's success path: the JSON reply must carry Square's URL.
test('submit: the page script gets Square\'s URL as JSON', async () => {
  const res = await call('/submit', post({ type: 'solid', tone: 'neutral' }, { accept: 'application/json' }));
  assert.deepEqual(await res.json(), { url: 'https://square.link/u/PL1' });
});

// Catches: a missing or unknown term charged as some default plan.
test('submit: a term other than 3 or 6 months makes no link', async () => {
  const res = await call('/submit', post({ type: 'solid', tone: 'neutral', commitment: '12' }));
  assert.equal(res.headers.get('location'), '/style-quiz?error=invalid_plan');
  assert.equal(links.length, 0);
});

type Handler = (e?: { preventDefault(): void }) => unknown;
type Stub = {
  dataset: Record<string, string>; textContent: string; innerHTML: string; value: string; hidden: boolean;
  style: Record<string, string>; listeners: Record<string, Handler>;
  classList: { add(): void; remove(): void; toggle(): void };
  addEventListener(t: string, fn: Handler): void;
  querySelector(): null; querySelectorAll(): Stub[]; closest(): Stub;
};
function stub(dataset: Record<string, string> = {}): Stub {
  const s: Stub = {
    dataset, textContent: '', innerHTML: '', value: '', hidden: false, style: {}, listeners: {},
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener(t, fn) { s.listeners[t] = fn; },
    querySelector: () => null, querySelectorAll: () => [], closest: () => stub(),
  };
  return s;
}

const quizSrc = readFileSync(new URL('../public/js/style-quiz.js', import.meta.url), 'utf8');

/**
 * Runs the real quiz script (public/js/style-quiz.js) against a stub document (as
 * test/custom-order-photos-client.test.ts does), with the page's JSON data tags,
 * and answers it to the cart. Every single element it looks up is a stub kept by selector.
 */
function runQuiz(page: string, answers: [string, string][], globals: Record<string, unknown> = {}) {
  assert.ok(page.includes('<script src="/js/style-quiz.js" defer></script>'), 'the page does not load the quiz script');
  const json = (id: string) => {
    const m = page.match(new RegExp(`<script type="application/json" id="${id}">([^<]*)</script>`));
    assert.ok(m, `no #${id} in the page`);
    return { textContent: m[1] };
  };
  const one: Record<string, Stub> = {};
  const next = stub({ sqGo: 'next' });
  const picks = answers.map(([sqQ, sqVal]) => stub({ sqQ, sqVal }));
  const commit3 = stub({ sqCommitPick: '3' });
  const color = stub({ sqColor: 'pinks' });
  const lists: Record<string, Stub[]> = {
    '[data-sq-go]': [next], '[data-sq-q]': picks, '[data-sq-commit-pick]': [commit3], '[data-sq-color]': [color],
  };
  const document = {
    getElementById: json,
    querySelector: (sel: string) => (one[sel] ??= stub()),
    querySelectorAll: (sel: string) => lists[sel] ?? [],
  };
  runInNewContext(quizSrc, { document, window: { scrollTo() {} }, ...globals });
  for (const p of picks) p.listeners.click();
  color.listeners.click();
  commit3.listeners.click();
  for (let i = 0; i < 8; i++) next.listeners.click(); // q1 to cart: the script stops at the cart pane
  return (sel: string) => one[sel];
}

const BASE: [string, string][] = [['shape', 'Almond'], ['length', 'Short']];

// Catches: the page showing the ?plan= tier before any answer, and the price the
// customer sees (tier label, commit cards, cart) not being the tier the server orders.
test('page: ?plan= sets no tier; the script shows the answers tier and its prices', async () => {
  const page = await (await call('/?plan=luxe')).text();
  assert.equal(page.match(/data-sq-tier-label>([^<]*)</)?.[1], 'Plan set by your answers', 'the ?plan=luxe tier is shown before the answers');
  assert.ok(!page.includes('name="plan"'), 'the page still posts a plan field');
  const shown = (answers: [string, string][]) => {
    const el = runQuiz(page, [...BASE, ...answers]);
    return [
      el('[data-sq-tier-label]').textContent, String(el('[data-sq-per="p3"]').textContent),
      String(el('[data-sq-total="p3"]').textContent), el('[data-sq-cart-price]').innerHTML, el('[data-sq-sum-total]').textContent,
    ];
  };
  assert.deepEqual(shown([['type', 'design'], ['design', 'bold'], ['scope', 'all']]),
    ['Luxe Plan', '50', '150', '$50<span>/set</span>', '$155.99'], 'bold design');
  assert.deepEqual(shown([['type', 'design'], ['design', 'simple'], ['scope', 'accent']]),
    ['Classic Plan', '40', '120', '$40<span>/set</span>', '$125.99'], 'simple design');
  assert.deepEqual(shown([['type', 'solid'], ['tone', 'bright']]),
    ['Classic Plan', '40', '120', '$40<span>/set</span>', '$125.99'], 'solid, bright tone');
});

// Catches: Place Order posting the form as a page load, so a Square failure leaves
// the quiz (all answers lost); and a good reply not sending the customer to Square.
test('script: Place Order shows a refused link inline and keeps the page; a link opens Square', async () => {
  const page = await (await call('/')).text();
  let reply: object = { error: 'We could not open the payment page.' };
  const sent: { url: string; init: RequestInit }[] = [];
  const window = { scrollTo() {}, location: { href: '' } };
  const el = runQuiz(page, [...BASE, ['type', 'solid'], ['tone', 'neutral']], {
    window,
    FormData: class { form: unknown; constructor(form: unknown) { this.form = form; } },
    fetch: async (url: string, init: RequestInit) => { sent.push({ url, init }); return { json: async () => reply }; },
  });
  const form = el('[data-sq-form]');
  let prevented = false;
  await form.listeners.submit({ preventDefault() { prevented = true; } });
  assert.ok(prevented, 'the form still posts as a page load');
  assert.equal(sent[0].url, '/style-quiz/submit');
  assert.equal((sent[0].init.headers as Record<string, string>).accept, 'application/json');
  assert.equal(el('[data-sq-error]').textContent, 'We could not open the payment page.');
  assert.equal(el('[data-sq-error]').hidden, false);
  assert.equal(window.location.href, '', 'a refused link left the quiz');
  reply = { url: 'https://square.link/u/PL1' };
  await form.listeners.submit({ preventDefault() {} });
  assert.equal(window.location.href, 'https://square.link/u/PL1');
  assert.equal(el('[data-sq-error]').hidden, true);
});

// Catches (#32): requireAuth's 401 {error:'auth_required'} shown as the raw code, with no
// way to sign in, or the quiz left (answers lost) when the session ended mid-quiz.
test('script: a 401 auth_required shows the sign-in line with a /login link and keeps the page', async () => {
  const page = await (await call('/')).text();
  const window = { scrollTo() {}, location: { href: '' } };
  const el = runQuiz(page, [...BASE, ['type', 'solid'], ['tone', 'neutral']], {
    window,
    FormData: class { constructor(_form: unknown) {} },
    fetch: async () => ({ status: 401, json: async () => ({ error: 'auth_required' }) }),
  });
  await el('[data-sq-form]').listeners.submit({ preventDefault() {} });
  const err = el('[data-sq-error]');
  assert.equal(err.innerHTML, 'Please <a href="/login?return_to=%2Fstyle-quiz" target="_blank" rel="noopener">sign in</a> to send your order.');
  assert.equal(err.hidden, false);
  assert.equal(window.location.href, '', 'the quiz page was left');
  assert.equal(el('[data-sq-submit]').disabled, false, 'Place Order stays disabled after sign-in');
});

// Catches: ?error= ignored, so a bad email or the rate limit sends the customer back with no word.
test('page: invalid_email and rate_limited show a message', async () => {
  const bad = await (await call('/?error=invalid_email')).text();
  assert.match(bad, /class="alert alert-error"[^>]*>Please enter a valid email address\./);
  const limited = await (await call('/?error=rate_limited')).text();
  assert.match(limited, /class="alert alert-error"[^>]*>Too many orders from this connection/);
  const none = await (await call('/')).text();
  // The checkout step's hidden script error slot (data-sq-error) is not a shown error.
  assert.ok(!none.includes('class="alert alert-error">'));
});

// Catches: no fine print on the checkout step, and the total labelled as if it held tax.
test('page: checkout step has the fine print; total is labelled before tax', async () => {
  const page = await (await call('/')).text();
  const start = page.indexOf('data-sq-pane="checkout"');
  const checkout = page.slice(start, page.indexOf('</form>', start));
  assert.match(checkout, /Nail Tech's Pick sets are final sale\. Your style profile is creative direction, not a guarantee\./);
  assert.ok(page.includes('<span>Total before tax</span>'));
  assert.ok(!page.includes('Subtotal (+ tax)'));
});

// Catches: em dashes the customer reads on the quiz page (meta description, questions,
// lone-dash cart placeholders) and in the text the script writes (profile, cart name).
test('page and script: no em dash in what the customer reads', async () => {
  const page = await (await call('/')).text();
  assert.doesNotMatch(page.slice(page.indexOf('<main>'), page.indexOf('</main>')), /—/, 'quiz page body');
  assert.doesNotMatch(page.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? '', /—/, 'meta description');
  const el = runQuiz(page, [...BASE, ['type', 'solid'], ['tone', 'neutral']]);
  assert.equal(el('[data-sq-cart-name]').textContent, "Nail Tech's Pick: Classic (3 months)");
  assert.doesNotMatch(el('[data-sq-profile-text]').textContent, /—/, 'profile text');
  // The bold, all-nails profile message (style-quiz.js:198) is its own string.
  const bold = runQuiz(page, [...BASE, ['type', 'design'], ['design', 'bold'], ['scope', 'all']]);
  assert.equal(bold('[data-sq-profile-name]').textContent, 'Full Expression', 'not the bold, all-nails branch');
  assert.doesNotMatch(bold('[data-sq-profile-text]').textContent, /—/, 'bold, all-nails profile text');
});
