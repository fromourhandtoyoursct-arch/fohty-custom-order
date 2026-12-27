// The "Check your email" page shows the typed address and a way to change it (#57). POST /login keeps
// the address and return_to in a short-lived HttpOnly cookie, never in the redirect URL. Runs through
// the Worker (src/index.ts) over the in-memory D1, so the real csrf middleware and limits run.
// Imports the loader hooks first, so it also runs alone with `node --test`.
import '../scripts/ts-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryDb } from './helpers/memory-db.ts';

const { default: worker } = await import('../src/index.ts');

const ORIGIN = 'https://shop.example.test';
const CSRF = 'fixedcsrftoken';
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const db = memoryDb();
const env: Record<string, unknown> = { DB: db.db, CACHE: { get: async () => null }, SITE_ORIGIN: ORIGIN, EMAIL_FROM: 'noreply@example.test', EMAIL_FROM_NAME: 'Test' };
const TODAY = `<p>We've sent you a link to sign in. It will expire in 15 minutes.</p>`;

let ipSeq = 0;
function fetchPage(path: string, init: RequestInit = {}) {
  return worker.fetch(new Request(`${ORIGIN}${path}`, { redirect: 'manual', ...init }), env as never, ctx);
}

/** Posts the sign-in form; returns the response and the `__Host-mlsent` cookie it set. */
async function postLogin(email: string, returnTo?: string, ip = `10.0.0.${++ipSeq}`) {
  const body = new URLSearchParams({ _csrf: CSRF, email });
  if (returnTo) body.set('return_to', returnTo);
  const res = await fetchPage('/login', {
    method: 'POST', body,
    headers: { cookie: `__Host-csrf=${CSRF}`, 'content-type': 'application/x-www-form-urlencoded', 'cf-connecting-ip': ip },
  });
  const sent = res.headers.getSetCookie().find((h) => h.startsWith('__Host-mlsent='));
  return { res, sent, pair: sent?.split(';')[0] ?? '' };
}

async function getPage(path: string, cookies = '') {
  const res = await fetchPage(path, { headers: { cookie: `__Host-csrf=${CSRF}${cookies ? `; ${cookies}` : ''}` } });
  assert.equal(res.status, 200, `GET ${path}`);
  return { res, page: await res.text() };
}

// Catches: the page not showing the typed address, the address put in the redirect URL, the cookie
// missing HttpOnly/Secure/SameSite Strict/15 minutes, the page being cacheable, or an em dash coming back.
test('POST /login: the sent page shows the typed address in bold, and no redirect URL holds it', async () => {
  const { res, sent, pair } = await postLogin('Ann.Lee+nails@Example.co', '/custom-order');
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/login?sent=1', 'POST /login redirect');
  assert.ok(sent, 'POST /login sets no __Host-mlsent cookie');
  assert.match(sent!, /HttpOnly/i);
  assert.match(sent!, /Secure/i);
  assert.match(sent!, /SameSite=Strict/i);
  assert.match(sent!, /Max-Age=900/i);
  const { res: got, page } = await getPage('/login?sent=1', pair);
  assert.equal(got.headers.get('cache-control'), 'no-store', 'GET /login?sent=1 Cache-Control');
  assert.ok(page.includes('<p><strong>Check your email.</strong></p>'), 'GET /login?sent=1 heading');
  assert.ok(page.includes('<p>We sent a sign-in link to <strong class="auth-sent-email">ann.lee+nails@example.co</strong>. It will expire in 15 minutes.</p>'), 'GET /login?sent=1 address line');
  const change = '/login?change=1&amp;return_to=%2Fcustom-order';
  assert.ok(page.includes(`<p>Wrong address? <a href="${change}">Use a different email</a>.</p>`), 'GET /login?sent=1 change line');
  assert.ok(page.includes(`Check your spam folder or <a href="${change}">try again</a>.`), 'GET /login?sent=1 try again link');
  assert.ok(!page.includes(TODAY), 'GET /login?sent=1 still shows the line with no address');
  assert.ok(!page.includes('—'), 'GET /login?sent=1 has an em dash');
});

// Catches: a forged cookie's address rendered without the EMAIL_RE check (markup on the page) or its
// return_to used without safeReturnTo (an off-site change link), and a missing cookie breaking today's page.
test('GET /login?sent=1: no cookie or a bad one gives today\'s page', async () => {
  const forged = (v: unknown) => `__Host-mlsent=${encodeURIComponent(JSON.stringify(v))}`;
  const cases: [string, string][] = [
    ['no cookie', ''],
    ['not JSON', '__Host-mlsent=nope'],
    ['markup address', forged({ email: '<img src=x onerror=alert(1)>@x.co', returnTo: '' })],
    ['off-site return_to', forged({ email: 'ann@example.co', returnTo: '//evil.example' })],
  ];
  for (const [name, cookie] of cases) {
    const { page } = await getPage('/login?sent=1', cookie);
    assert.ok(page.includes(TODAY), `GET /login?sent=1 with ${name} lacks today's line`);
    assert.ok(page.includes('Check your spam folder or <a href="/login">try again</a>.'), `GET /login?sent=1 with ${name} try again link`);
    assert.ok(!page.includes('Wrong address?') && !page.includes('onerror') && !page.includes('evil.example'), `GET /login?sent=1 with ${name} uses the cookie`);
  }
});

// Catches: a suppressed or rate-limited address getting a different redirect, no cookie or another
// page, which would show the visitor which addresses are limited or suppressed.
test('POST /login: a suppressed or rate-limited address gets the same page as any other', async () => {
  db.sql.prepare(`INSERT INTO suppression_list (email, reason) VALUES (?, ?)`).run('gone@example.co', 'bounce');
  const suppressed = await postLogin('gone@example.co');
  let limited = await postLogin('busy@example.co');
  for (let i = 0; i < 5; i++) limited = await postLogin('busy@example.co'); // RL_LOGIN_EMAIL allows 5 an hour
  for (const [name, { res, pair }, email] of [['suppressed', suppressed, 'gone@example.co'], ['rate-limited', limited, 'busy@example.co']] as const) {
    assert.equal(res.headers.get('location'), '/login?sent=1', `${name} POST /login redirect`);
    const { page } = await getPage('/login?sent=1', pair);
    assert.ok(page.includes(`We sent a sign-in link to <strong class="auth-sent-email">${email}</strong>.`), `${name} GET /login?sent=1 address line`);
  }
});

// Catches: the change link losing the typed address or return_to, so a customer who fixes a typo
// is not sent back to the custom order form; and signing in leaving the address cookie behind.
test('"Use a different email" opens the form filled in, and signing in still returns to /custom-order', async () => {
  const first = await postLogin('ann@exmaple.co', '/custom-order');
  const { page: form } = await getPage('/login?change=1&return_to=%2Fcustom-order', first.pair);
  assert.ok(form.includes('placeholder="you@example.com" value="ann@exmaple.co"'), 'GET /login?change=1 email not filled in');
  assert.ok(form.includes('<input type="hidden" name="return_to" value="/custom-order">'), 'GET /login?change=1 return_to');
  // Without ?change=1 the form stays empty, as it is for a new visit.
  assert.ok(!(await getPage('/login', first.pair)).page.includes('value="ann@exmaple.co"'), 'GET /login fills in the address');

  // Capture the sign-in link from the Resend call instead of sending it.
  const realFetch = globalThis.fetch;
  let mail = '';
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    mail = String(init?.body ?? '');
    return new Response(JSON.stringify({ id: 'm1' }), { status: 200 });
  }) as typeof fetch;
  env.RESEND_API_KEY = 'test-key';
  try {
    const second = await postLogin('ann@example.co', '/custom-order');
    const token = /\/auth\/magic\/([A-Za-z0-9_-]+)/.exec(mail)?.[1];
    assert.ok(token, 'no sign-in link in the email');
    const init = second.res.headers.getSetCookie().find((h) => h.startsWith('__Host-mlinit='))!.split(';')[0];
    const signedIn = await fetchPage(`/auth/magic/${token}`, { headers: { cookie: `${init}; ${second.pair}`, 'cf-connecting-ip': '10.9.9.9' } });
    assert.equal(signedIn.status, 303);
    assert.equal(signedIn.headers.get('location'), '/custom-order', 'GET /auth/magic redirect');
    const cleared = signedIn.headers.getSetCookie().find((h) => h.startsWith('__Host-mlsent='));
    assert.match(cleared ?? '', /Max-Age=0/i, 'signing in does not clear __Host-mlsent');
  } finally {
    globalThis.fetch = realFetch;
    delete env.RESEND_API_KEY;
  }
});

// Catches: POST /auth/magic/confirm not clearing __Host-mlsent. A link clicked in webmail is a
// cross-site navigation, so the SameSite Strict __Host-mlinit cookie is not sent and the customer
// signs in through the confirm page; without the clear the sent page keeps the address for 15 minutes.
test('signing in through the confirm page (link opened from webmail) clears the address cookie', async () => {
  const realFetch = globalThis.fetch;
  let mail = '';
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    mail = String(init?.body ?? '');
    return new Response(JSON.stringify({ id: 'm1' }), { status: 200 });
  }) as typeof fetch;
  env.RESEND_API_KEY = 'test-key';
  try {
    const login = await postLogin('bea@example.co', '/custom-order');
    const token = /\/auth\/magic\/([A-Za-z0-9_-]+)/.exec(mail)?.[1];
    assert.ok(token, 'no sign-in link in the email');
    // No __Host-mlinit: the browser drops it on a cross-site click.
    const confirm = await fetchPage(`/auth/magic/${token}`, { headers: { cookie: `__Host-csrf=${CSRF}; ${login.pair}`, 'cf-connecting-ip': '10.9.9.8' } });
    assert.ok((await confirm.text()).includes('action="/auth/magic/confirm"'), 'GET /auth/magic without __Host-mlinit shows no confirm form');
    const signedIn = await fetchPage('/auth/magic/confirm', {
      method: 'POST', body: new URLSearchParams({ _csrf: CSRF, token: token! }),
      headers: { cookie: `__Host-csrf=${CSRF}; ${login.pair}`, 'content-type': 'application/x-www-form-urlencoded', 'cf-connecting-ip': '10.9.9.8' },
    });
    assert.equal(signedIn.status, 303);
    assert.equal(signedIn.headers.get('location'), '/custom-order', 'POST /auth/magic/confirm redirect');
    const cleared = signedIn.headers.getSetCookie().find((h) => h.startsWith('__Host-mlsent='));
    assert.match(cleared ?? '', /Max-Age=0/i, 'POST /auth/magic/confirm does not clear __Host-mlsent');
  } finally {
    globalThis.fetch = realFetch;
    delete env.RESEND_API_KEY;
  }
});

// Textual check: no layout runs in node, so the wrap rule for a long address can only be read from the stylesheet.
test('a long address wraps on a phone', async () => {
  const { readFileSync } = await import('node:fs');
  assert.match(readFileSync(new URL('../public/global.css', import.meta.url), 'utf8'), /\.auth-sent-email \{ overflow-wrap: anywhere; \}/);
});
