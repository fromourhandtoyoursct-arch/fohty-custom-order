// The style quiz route as it runs: tier from the answers (not ?plan=), Place Order
// making a Square payment link (plan total plus shipping) after saving the answers in
// D1, the error messages, the checkout fine print and the total label. The .tsx route
// uses extensionless imports Node cannot load, so it is bundled once with esbuild
// (installed with wrangler) and driven with app.request(), over the in-memory D1.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { STUDIO_EMAIL } from '../src/lib/admin.ts';
import { addUser, memoryDb } from './helpers/memory-db.ts';
import { signedIn } from './helpers/signed-in.ts';
import { runPageScript } from './helpers/page-script.ts';

type App = { request: (path: string, init: RequestInit, env: object, ctx: object) => Promise<Response> };
let quiz: App;
let sendQuizPaidEmails: (env: object, quizId: string) => Promise<void>;

const realFetch = globalThis.fetch;
const realWarn = console.warn;
const realLog = console.log;
const RESEND = 'https://api.resend.com/emails';
const LINK = '/v2/online-checkout/payment-links';

/** Square payment link bodies and email sends of the last call(). */
let links: { order: { reference_id: string; line_items: Record<string, unknown>[]; metadata: Record<string, string>; pricing_options?: object; taxes?: object[] }; checkout_options: { redirect_url: string } }[] = [];
let mails: unknown[] = [];
/** When set, Square refuses the payment link with this status and error code. */
let squareFails: { status: number; code: string } | null = null;
/** The style_quiz_orders rows as they were when Square was called. */
let rowsAtLink: unknown[] = [];
let sqlNow: ReturnType<typeof memoryDb>['sql'];

before(async () => {
  const out = await build({
    entryPoints: ['src/routes/style-quiz.tsx', 'src/lib/style-quiz-orders.ts'],
    bundle: true, format: 'esm', platform: 'node', write: false, outdir: 'out', logLevel: 'silent',
  });
  const load = async (name: string) => {
    const file = out.outputFiles.find((f) => f.path.endsWith(`${name}.js`));
    assert.ok(file, `no bundle for ${name}`);
    return import(`data:text/javascript;base64,${Buffer.from(file.text).toString('base64')}`);
  };
  // Signed in: the quiz is behind requireAuth (sign-in itself: test/account-required.test.ts).
  quiz = signedIn((await load('style-quiz')).default as App);
  sendQuizPaidEmails = (await load('style-quiz-orders')).sendQuizPaidEmails;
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

/** One request with a fresh in-memory D1 (savedSizes put on the account first); returns the response, the database and the env. */
async function call(path: string, init: RequestInit = {}, savedSizes?: object) {
  links = [];
  mails = [];
  rowsAtLink = [];
  const { sql, db } = memoryDb();
  const user = addUser(sql, 'ana@example.test'); // the signed-in account (signedIn's id 1)
  if (savedSizes) sql.prepare(`UPDATE users SET nail_sizes = ? WHERE id = ?`).run(JSON.stringify(savedSizes), user);
  sqlNow = sql;
  const kv = { get: async () => null, put: async () => undefined, delete: async () => undefined };
  const env = {
    DB: db, CACHE: kv, SESSIONS: kv, SITE_ORIGIN: 'https://example.test',
    EMAIL_FROM: 'noreply@example.test', EMAIL_FROM_NAME: 'Test', RESEND_API_KEY: 'k',
    SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't', SQUARE_LOCATION_ID: 'L1', SQUARE_CT_TAX_ID: 'TAX-CT',
  };
  const pending: Promise<unknown>[] = [];
  const res = await quiz.request(path, init, env, { waitUntil: (p: Promise<unknown>) => pending.push(p), passThroughOnException() {} });
  await Promise.all(pending);
  return Object.assign(res, { sql, env, user });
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
  // #50: the quiz's state "ct" is Connecticut, so the plan carries the CT tax with Square's own rules off.
  assert.deepEqual(links[0].order.taxes, [{ catalog_object_id: 'TAX-CT', scope: 'ORDER' }]);
  assert.deepEqual(links[0].order.pricing_options, { auto_apply_taxes: false });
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

// Catches (#50): a plan shipped to New York charged the CT tax, or by Square's own tax rules.
test('submit: a New York plan carries no tax, Square\'s tax rules off', async () => {
  await call('/submit', post({ state: 'New York', city: 'Albany', zip: '12207' }));
  assert.equal(links.length, 1);
  assert.equal(links[0].order.taxes, undefined);
  assert.deepEqual(links[0].order.pricing_options, { auto_apply_taxes: false });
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

// Catches (#45 D1): Square's address form turned off because the quiz took an address,
// so the paid set reaches Square with no shipping address (prefill alone sets none).
test('submit: the Square link asks for the shipping address, prefilled with the typed one', async () => {
  await call('/submit', post({ type: 'solid', tone: 'neutral' }));
  assert.equal(links[0].checkout_options.ask_for_shipping_address, true);
  assert.deepEqual(links[0].pre_populated_data.buyer_address, {
    first_name: 'Ana', last_name: 'B', address_line_1: '12 Elm St', locality: 'Hartford',
    administrative_district_level_1: 'CT', postal_code: '06103', country: 'US',
  });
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
  assert.ok(page.includes('<script src="/js/us-states.js" defer></script>'), 'the page does not load the state reader');
  const json = (id: string) => {
    const m = page.match(new RegExp(`<script type="application/json" id="${id}">([^<]*)</script>`));
    assert.ok(m, `no #${id} in the page`);
    return { textContent: m[1] };
  };
  // The State box as the page renders it (its message from data-sq-state-error), typed "ct" as post() sends.
  const stateBox = stub({ sqStateError: page.match(/data-sq-state-error="([^"]*)"/)?.[1] ?? '' });
  stateBox.value = 'ct';
  const one: Record<string, Stub> = { '[data-sq-state]': stateBox };
  const next = stub({ sqGo: 'next' });
  const back = stub({ sqGo: 'back' });
  const picks = answers.map(([sqQ, sqVal]) => stub({ sqQ, sqVal }));
  const commit3 = stub({ sqCommitPick: '3' });
  const color = stub({ sqColor: 'pinks' });
  // One stub per pane the page has, so the trail shows which pane each Next opens.
  const panes = [...page.matchAll(/data-sq-pane="([^"]+)"/g)].map((m) => stub({ sqPane: m[1] }));
  const lists: Record<string, Stub[]> = {
    '[data-sq-go]': [next, back], '[data-sq-q]': picks, '[data-sq-commit-pick]': [commit3], '[data-sq-color]': [color],
    '[data-sq-pane]': panes,
  };
  const document = {
    getElementById: json,
    querySelector: (sel: string) => (one[sel] ??= stub()),
    querySelectorAll: (sel: string) => lists[sel] ?? [],
  };
  runPageScript(quizSrc, { document, window: { scrollTo() {} }, ...globals });
  for (const p of picks) p.listeners.click();
  color.listeners.click();
  commit3.listeners.click();
  /** [the pane shown, the progress bar's width] after each Next. */
  const trail: [string, string][] = [];
  for (let i = 0; i < 9; i++) { // q1 through the cart to checkout, where Next stays, on the longer (design) branch
    next.listeners.click();
    trail.push([panes.filter((p) => !p.hidden).map((p) => p.dataset.sqPane).join(','), one['[data-sq-fill]'].style.width]);
  }
  /** Clicks Back and returns the pane it shows. */
  const goBack = () => { back.listeners.click(); return panes.filter((p) => !p.hidden).map((p) => p.dataset.sqPane).join(','); };
  return Object.assign((sel: string) => one[sel], { trail, goBack });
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

// Catches (#45 D2): the quiz box's maxlength 2 cutting "Connecticut" to "Co" (Colorado), a typed
// name sent to the server as typed, or a refused state posted instead of shown inline.
test('script: Place Order puts CT in the State box for "Connecticut" and refuses "Conn" inline without posting', async () => {
  const page = await (await call('/')).text();
  assert.match(page.match(/<input name="state"[^>]*>/)?.[0] ?? '', /\bmaxlength="40"/);
  const sent: string[] = [];
  const window = { scrollTo() {}, location: { href: '' } };
  const el = runQuiz(page, [...BASE, ['type', 'solid'], ['tone', 'neutral']], {
    window,
    FormData: class { constructor(_form: unknown) {} },
    fetch: async (url: string) => { sent.push(url); return { json: async () => ({ url: 'https://square.link/u/PL1' }) }; },
  });
  el('[data-sq-state]').value = 'Conn';
  await el('[data-sq-form]').listeners.submit({ preventDefault() {} });
  assert.equal(el('[data-sq-error]').textContent, 'Please enter your state, like CT or Connecticut.');
  assert.equal(el('[data-sq-error]').hidden, false);
  assert.deepEqual(sent, [], '"Conn" was posted');
  el('[data-sq-state]').value = ' Connecticut';
  await el('[data-sq-form]').listeners.submit({ preventDefault() {} });
  assert.equal(el('[data-sq-state]').value, 'CT');
  assert.deepEqual(sent, ['/style-quiz/submit']);
});

// Catches (#45 D2): the server sending a typed "Conn" or "XX" to Square, or saving the order first.
test('submit: "Conn" and "XX" get the state error, no row and no Square link', async () => {
  for (const state of ['Conn', 'XX']) {
    const res = await call('/submit', post({ type: 'solid', tone: 'neutral', state }, { accept: 'application/json' }));
    assert.equal(res.status, 400, state);
    assert.deepEqual(await res.json(), { error: 'Please enter your state, like CT or Connecticut.' }, state);
    assert.equal(links.length, 0, `${state} reached Square`);
    assert.equal(res.sql.prepare(`SELECT * FROM style_quiz_orders`).all().length, 0, state);
  }
  const page = await (await call('/?error=invalid_state')).text();
  assert.match(page, /class="alert alert-error"[^>]*>Please enter your state, like CT or Connecticut\./);
});

// Catches (#45 D2): a full name with a trailing space refused, or sent to Square cut to "CO".
test('submit: "connecticut " reaches Square and the saved answers as CT', async () => {
  const res = await call('/submit', post({ type: 'solid', tone: 'neutral', state: 'connecticut ' }));
  assert.equal(links[0].pre_populated_data.buyer_address.administrative_district_level_1, 'CT');
  const row = res.sql.prepare(`SELECT answers_json FROM style_quiz_orders`).get() as { answers_json: string };
  assert.equal(JSON.parse(row.answers_json).state, 'CT');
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

// Catches (#51): the quiz's Rush line still saying "Ships next business day" for a set made by hand.
test('page: the Rush shipping row has the made-to-order Rush line', async () => {
  const page = await (await call('/')).text();
  const rush = page.slice(page.indexOf('data-sq-ship="rush"'), page.indexOf('</button>', page.indexOf('data-sq-ship="rush"')));
  assert.ok(rush.includes('<div class="sq-ship-sub">We make yours first. Ships in 1 to 2 business days, priority delivery.</div>'), rush);
});

// Catches (#51 follow-up): the quiz's Standard row not showing the module's delivery line, word for
// word (it had its own copy, with no full stop).
test('page: the Standard shipping row has the shipping-timing delivery line', async () => {
  const { STANDARD_DELIVERY } = await import('../src/lib/shipping-timing.ts');
  const page = await (await call('/')).text();
  const std = page.slice(page.indexOf('data-sq-ship="standard"'), page.indexOf('</button>', page.indexOf('data-sq-ship="standard"')));
  assert.ok(std.includes(`<div class="sq-ship-sub">${STANDARD_DELIVERY}</div>`), std);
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

/** The size screen's pane on the quiz page. */
function sizesPane(page: string) {
  const start = page.indexOf('data-sq-pane="sizes"');
  assert.ok(start >= 0, 'no size screen');
  return page.slice(start, page.indexOf('data-sq-pane="q3"'));
}

// Catches (#40): the size screen missing, out of place (not right after length), in the custom order
// form's look instead of the quiz's, with other words, its Next disabled, or "Send me all 24" not chosen
// when nothing is saved; or the page not loading the script that opens the size box.
test('page: the size screen follows the length question, with the question and "Send me all 24" chosen', async () => {
  const page = await (await call('/')).text();
  assert.ok(page.indexOf('data-sq-pane="q2"') < page.indexOf('data-sq-pane="sizes"'), 'size screen before length');
  const pane = sizesPane(page);
  assert.match(pane, /<h2 class="sq-q">Do you know your nail sizes\?<\/h2>/);
  assert.match(pane, /<label class="sq-pill"><input type="radio" name="nail_sizes" value="all24" checked data-sz-mode><span>Send me all 24<\/span><\/label>/);
  assert.match(pane, /<label class="sq-pill"><input type="radio" name="nail_sizes" value="known" data-sz-mode><span>I know my sizes<\/span><\/label>/);
  assert.match(pane, /<p class="sq-sub sq-sz-all" data-sz-all>24 nails, XS through XL, so you can find your fit\.<\/p>/);
  assert.match(pane, /class="sz-box" data-sz-box hidden/);
  for (const label of ['Pick a size for each finger', 'Thumb', 'Pointer', 'Middle', 'Ring', 'Pinky', 'Left hand', 'Right hand',
    'My left and right hands are different', 'We save these in your account for next time.']) assert.ok(pane.includes(label), label);
  assert.match(pane, /<select name="size_right_pinky">\s*<option value="">Select<\/option>\s*<option>XS<\/option><option>S<\/option><option>M<\/option><option>L<\/option><option>XL<\/option>/);
  assert.match(pane, /<button type="button" class="sq-next" data-sq-go="next">Next<\/button>/);
  assert.ok(page.includes('<script src="/js/nail-sizes.js" defer></script>'), 'the size script is not loaded');
});

// Catches (#40): saved sizes not filling the quiz's size screen, or the right hand's row hidden when the hands differ.
test('page: with saved sizes the size screen opens on "I know my sizes" with them filled in', async () => {
  const pane = sizesPane(await (await call('/', {}, { left: ['M', 'S', '', '', ''], right: ['', '', '', '', 'XS'] })).text());
  assert.match(pane, /value="all24" data-sz-mode>/);
  assert.match(pane, /value="known" checked data-sz-mode>/);
  assert.match(pane, /data-sz-all hidden>/);
  assert.match(pane, /class="sz-box" data-sz-box>/);
  assert.match(pane, /class="sz-right" data-sz-right>/);
  assert.match(pane, /data-sz-differ checked>/);
  const chosen = (name: string) =>
    pane.match(new RegExp(`<select name="${name}">([\\s\\S]*?)</select>`))?.[1].match(/<option selected>(\w+)</)?.[1] ?? '';
  assert.deepEqual(['size_left_thumb', 'size_left_pointer', 'size_left_middle', 'size_right_thumb', 'size_right_pinky'].map(chosen),
    ['M', 'S', '', '', 'XS']);
  assert.equal(pane.match(/<option selected>/g)?.length, 3, 'only the saved fingers are chosen');
});

// Catches (#40): a quiz branch skipping the size screen, the progress bar not counting it (two panes at
// one width), or Back from the type question jumping over it.
test('script: both branches pass through the size screen after length, and the progress bar counts it', async () => {
  const page = await (await call('/')).text();
  const solid = runQuiz(page, [...BASE, ['type', 'solid'], ['tone', 'neutral']]);
  assert.deepEqual(solid.trail, [['q2', '9%'], ['sizes', '18%'], ['q3', '27%'], ['q4a', '36%'], ['q6', '64%'],
    ['profile', '73%'], ['cart', '82%'], ['checkout', '91%'], ['checkout', '91%']]);
  const design = runQuiz(page, [...BASE, ['type', 'design'], ['design', 'simple'], ['scope', 'all']]);
  assert.deepEqual(design.trail.map(([p]) => p), ['q2', 'sizes', 'q3', 'q4b', 'q5', 'q6', 'profile', 'cart', 'checkout']);
  const backs = Array.from({ length: 8 }, () => design.goBack());
  assert.deepEqual(backs, ['cart', 'profile', 'q6', 'q5', 'q4b', 'q3', 'sizes', 'q2']);
});

/** The email sent to `to` by the last call or sendQuizPaidEmails. */
function mailTo(to: string): string {
  const m = (mails as { to: string[]; html: string }[]).find((e) => e.to.includes(to));
  assert.ok(m, `no email to ${to}`);
  return m.html;
}

// Catches (#40): the quiz dropping the size answer or keeping a size outside XS to XL, the sizes not saved on
// the account, the answer changing the tier or the price, the paid studio brief without the sizes, or the
// customer's confirmation showing them.
test('submit and paid emails: the sizes are kept and saved, the studio brief shows them, the customer email does not', async () => {
  const res = await call('/submit', post({ type: 'design', design: 'bold', scope: 'all',
    nail_sizes: 'known', size_left_thumb: 'L', size_left_pointer: 'XXL', size_left_ring: 'S', size_right_thumb: 'M' }));
  const row = res.sql.prepare(`SELECT id, tier, amount_cents, answers_json FROM style_quiz_orders`).get() as Record<string, string | number>;
  const sizes = { left: ['L', '', '', 'S', ''], right: null };
  assert.deepEqual(JSON.parse(String(row.answers_json)).nailSizes, sizes);
  const saved = res.sql.prepare(`SELECT nail_sizes FROM users WHERE id = ?`).get(res.user) as { nail_sizes: string };
  assert.deepEqual(JSON.parse(saved.nail_sizes), sizes);
  assert.deepEqual([row.tier, row.amount_cents, links[0].order.line_items[0].base_price_money],
    ['luxe', 15599, { amount: 15000, currency: 'USD' }], 'Luxe 3 months plus Standard shipping, as with no size answer');
  await sendQuizPaidEmails(res.env, String(row.id));
  assert.match(mailTo(STUDIO_EMAIL), /Length<\/td><td[^>]*>Short<\/td><\/tr>\s*<tr><td[^>]*>Nail sizes<\/td><td[^>]*>Thumb L, Pointer not given, Middle not given, Ring S, Pinky not given<\/td>/);
  assert.doesNotMatch(mailTo('ana@example.test'), /Nail sizes|not given|Thumb|All 24/);
});

// Catches (#40): "Send me all 24" in the quiz clearing the saved sizes, or the studio brief not saying "All 24".
test('submit and paid emails: "Send me all 24" keeps the saved sizes and the studio brief says All 24', async () => {
  const before = { left: ['M', 'M', 'M', 'M', 'M'], right: null };
  const res = await call('/submit', post({ type: 'solid', tone: 'neutral', nail_sizes: 'all24', size_left_thumb: 'L' }), before);
  const row = res.sql.prepare(`SELECT id, answers_json FROM style_quiz_orders`).get() as Record<string, string>;
  assert.equal(JSON.parse(row.answers_json).nailSizes, 'all24');
  const saved = res.sql.prepare(`SELECT nail_sizes FROM users WHERE id = ?`).get(res.user) as { nail_sizes: string };
  assert.deepEqual(JSON.parse(saved.nail_sizes), before);
  await sendQuizPaidEmails(res.env, row.id);
  assert.match(mailTo(STUDIO_EMAIL), /Nail sizes<\/td><td[^>]*>All 24<\/td>/);
});

// Catches (#40): an order saved before the size question (no answer) given a size line in the studio brief.
test('paid emails: a quiz order with no size answer has no size line', async () => {
  const res = await call('/submit', post({ type: 'solid', tone: 'neutral' }));
  const row = res.sql.prepare(`SELECT id, answers_json FROM style_quiz_orders`).get() as Record<string, string>;
  assert.equal(JSON.parse(row.answers_json).nailSizes, undefined);
  await sendQuizPaidEmails(res.env, row.id);
  assert.doesNotMatch(mailTo(STUDIO_EMAIL), /Nail sizes/);
});
