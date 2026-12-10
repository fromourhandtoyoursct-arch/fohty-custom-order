// The style quiz route as it runs: tier from the answers (not ?plan=), the error
// messages, the checkout fine print and the total label. The .tsx route uses
// extensionless imports Node cannot load, so it is bundled once with esbuild
// (installed with wrangler) and driven with app.request().
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';

type App = { request: (path: string, init: RequestInit, env: object, ctx: object) => Promise<Response> };
let quiz: App;

const realFetch = globalThis.fetch;
const realWarn = console.warn;

before(async () => {
  const out = await build({
    entryPoints: ['src/routes/style-quiz.tsx'],
    bundle: true, format: 'esm', platform: 'node', write: false, outdir: 'out', logLevel: 'silent',
  });
  quiz = (await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`)).default as App;
  console.warn = () => {};
  globalThis.fetch = (async () => Response.json({ id: 'e1' })) as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
  console.warn = realWarn;
});

async function call(path: string, init: RequestInit = {}) {
  const kv = { get: async () => null, put: async () => undefined, delete: async () => undefined };
  const stmt = () => {
    const s = { bind: () => s, run: async () => ({}), first: async () => null, all: async () => ({ results: [] }) };
    return s;
  };
  const env = {
    DB: { prepare: stmt }, CACHE: kv, SESSIONS: kv, SITE_ORIGIN: 'https://example.test',
    EMAIL_FROM: 'noreply@example.test', EMAIL_FROM_NAME: 'Test', RESEND_API_KEY: 'k',
  };
  const pending: Promise<unknown>[] = [];
  const res = await quiz.request(path, init, env, { waitUntil: (p: Promise<unknown>) => pending.push(p), passThroughOnException() {} });
  await Promise.all(pending);
  return res;
}

function post(fields: Record<string, string>): RequestInit {
  const body = new FormData();
  const base = { email: 'ana@example.test', first: 'Ana', last: 'B', commitment: '3', shape: 'Almond', length: 'Short', colors: 'pinks' };
  for (const [k, v] of Object.entries({ ...base, ...fields })) body.set(k, v);
  return { method: 'POST', body };
}

// Catches: the order tier taken from the `plan` field (?plan=) instead of the answers.
test('submit: bold design is Luxe and solid or simple is Classic, whatever plan says', async () => {
  const cases: [Record<string, string>, string][] = [
    [{ plan: 'classic', type: 'design', design: 'bold', scope: 'all' }, 'luxe'],
    [{ plan: 'luxe', type: 'design', design: 'simple', scope: 'accent' }, 'classic'],
    [{ plan: 'luxe', type: 'solid', tone: 'bright' }, 'classic'],
  ];
  for (const [fields, want] of cases) {
    const res = await call('/submit', post(fields));
    assert.equal(res.headers.get('location'), `/style-quiz/thanks?plan=${want}`, JSON.stringify(fields));
  }
});

type Handler = () => void;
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
function runQuiz(page: string, answers: [string, string][]) {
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
  runInNewContext(quizSrc, { document, window: { scrollTo() {} } });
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

// Catches: ?error= ignored, so a bad email or the rate limit sends the customer back with no word.
test('page: invalid_email and rate_limited show a message', async () => {
  const bad = await (await call('/?error=invalid_email')).text();
  assert.match(bad, /class="alert alert-error"[^>]*>Please enter a valid email address\./);
  const limited = await (await call('/?error=rate_limited')).text();
  assert.match(limited, /class="alert alert-error"[^>]*>Too many orders from this connection/);
  const none = await (await call('/')).text();
  assert.ok(!none.includes('alert-error'));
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
