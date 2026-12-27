// Issue #58: the __Host-csrf cookie is given out only with our HTML pages and renewed by them, and
// a mismatch answers a browser with a usable page (Confirm sign in again, or "Let's try that
// again") while a script keeps the JSON 403. Runs through the Worker (src/index.ts) over the
// in-memory D1, so the real csrf middleware, onError and auth routes run, as
// test/account-nail-sizes.test.ts does.
// Imports the loader hooks first, so it also runs alone with `node --test`.
import '../scripts/ts-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryDb, signIn } from './helpers/memory-db.ts';
import { sha256Base64Url } from '../src/lib/crypto.ts';

const { default: worker } = await import('../src/index.ts');

const ORIGIN = 'https://shop.example.test';
const BROWSER = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

const db = memoryDb();
const env = { DB: db.db, CACHE: { get: async () => null }, SITE_ORIGIN: ORIGIN };

function fetchPage(path: string, init: RequestInit = {}) {
  return worker.fetch(new Request(`${ORIGIN}${path}`, { redirect: 'manual', ...init }), env as never, ctx);
}

/** The __Host-csrf value a response sets, or null when it sets none. */
function setCsrf(res: Response): string | null {
  for (const line of res.headers.getSetCookie()) {
    const m = /^__Host-csrf=([^;]*)/.exec(line);
    if (m) return m[1];
  }
  return null;
}

/** The _csrf value of the page's form. */
function formToken(page: string): string {
  const m = /name="_csrf" value="([^"]+)"/.exec(page);
  assert.ok(m, 'no _csrf field on the page');
  return m[1];
}

/** A pending magic link for ana, back to `redirectTo`; its init nonce matches no browser, so it asks to confirm. */
async function magicLink(token: string, redirectTo: string) {
  db.sql.prepare(`INSERT INTO magic_links (token_hash, init_nonce_hash, email, redirect_to, expires_at) VALUES (?, 'x', 'ana@example.test', ?, ?)`)
    .run(await sha256Base64Url(token), redirectTo, Math.floor(Date.now() / 1000) + 600);
}

const linkKept = async (token: string) =>
  Boolean(db.sql.prepare(`SELECT 1 FROM magic_links WHERE token_hash = ?`).get(await sha256Base64Url(token)));

function confirm(token: string, formCsrf: string, cookieCsrf: string | null) {
  return fetchPage('/auth/magic/confirm', {
    method: 'POST',
    body: new URLSearchParams({ _csrf: formCsrf, token }),
    headers: {
      accept: BROWSER,
      'content-type': 'application/x-www-form-urlencoded',
      ...(cookieCsrf ? { cookie: `__Host-csrf=${cookieCsrf}` } : {}),
    },
  });
}

// Catches the tester's bug: an icon 404 fetched without the page's cookie set a new one, so the
// Confirm page's form token no longer matched and the tap answered {"error":"CSRF token missing or invalid"}.
test('a first visit, then an icon 404 with no cookie, then Confirm signs in', async () => {
  const MAGIC = 'tok_csrf_first_visit_0001';
  await magicLink(MAGIC, '/account/orders');
  const page = await fetchPage(`/auth/magic/${MAGIC}`, { headers: { accept: BROWSER } });
  const html = await page.text();
  assert.match(html, /<h1>Confirm sign in<\/h1>/);
  let jar = setCsrf(page);
  assert.ok(jar, 'the Confirm page sets the csrf cookie');
  assert.equal(formToken(html), jar);

  const icon = await fetchPage('/favicon.ico');
  assert.equal(icon.status, 404);
  jar = setCsrf(icon) ?? jar; // a browser keeps the newest cookie it was given

  const res = await confirm(MAGIC, formToken(html), jar);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/account/orders');
  assert.equal(await linkKept(MAGIC), false);
});

// Catches the cookie being set by answers that are not our pages (an icon, a script, JSON, any 404).
test('a 404, JSON or missing asset answer sets no csrf cookie', async () => {
  for (const [path, accept] of [['/apple-touch-icon.png', '*/*'], ['/js/missing.js', '*/*'], ['/no-such-page', BROWSER], ['/health', '*/*']]) {
    const res = await fetchPage(path, { headers: { accept } });
    assert.equal(setCsrf(res), null, `${path} (status ${res.status}) set a csrf cookie`);
  }
});

// Catches a cookie that ends 12 hours after it was first set although its pages stay in use.
test('a page renews the cookie with the same value and a fresh 12 hours', async () => {
  const res = await fetchPage('/login', { headers: { accept: BROWSER, cookie: '__Host-csrf=keptvalue123' } });
  assert.equal(res.status, 200);
  assert.equal(setCsrf(res), 'keptvalue123');
  const line = res.headers.getSetCookie().find((l) => l.startsWith('__Host-csrf='));
  assert.match(line ?? '', /Max-Age=43200/);
  assert.equal(formToken(await res.text()), 'keptvalue123');
});

// Catches a Confirm tap with a missing or replaced cookie that showed the raw JSON error or used up the link.
test('Confirm with a missing or replaced cookie shows the button again, keeps the link, and the second tap signs in', async () => {
  for (const [i, cookie] of [null, 'replacedvalue'].entries()) {
    const MAGIC = `tok_csrf_retry_000${i}_abcdef`;
    await magicLink(MAGIC, '/style-quiz');
    const first = await confirm(MAGIC, 'pageformtoken', cookie);
    assert.equal(first.status, 200, `cookie ${cookie}`);
    const html = await first.text();
    assert.match(html, /<h1>Confirm sign in<\/h1>/);
    assert.match(html, /Please tap the button once more to sign in\./);
    assert.doesNotMatch(html, /CSRF token missing or invalid/);
    const fresh = setCsrf(first);
    assert.ok(fresh && fresh !== cookie, 'a fresh csrf cookie');
    assert.equal(formToken(html), fresh);
    assert.equal(await linkKept(MAGIC), true, 'the failed tap did not use the link up');

    const second = await confirm(MAGIC, formToken(html), fresh);
    assert.equal(second.status, 303);
    assert.equal(second.headers.get('location'), '/style-quiz');
  }
  // An unknown link with a mismatch gets its usual page, not a Confirm button.
  const unknown = await confirm('tok_csrf_never_issued_01', 'x', null);
  assert.match(await unknown.text(), /This sign-in link has expired or already been used\./);
});

// Catches another browser form with a bad token showing raw JSON, or doing its work.
test('another form with a bad token saves nothing and shows the try-again page', async () => {
  const { userId, token } = await signIn(db.sql, 'bo@example.test');
  const post = (referer: string) => fetchPage('/account/settings', {
    method: 'POST',
    body: new URLSearchParams({ _csrf: 'stalepagetoken', nail_sizes: 'known', size_left_thumb: 'XS' }),
    headers: {
      accept: BROWSER, referer,
      'content-type': 'application/x-www-form-urlencoded',
      cookie: `__Host-csrf=currentcookie; __Host-session=${token}`,
    },
  });
  const res = await post(`${ORIGIN}/account/settings?tab=sizes`);
  assert.equal(res.status, 403);
  const html = await res.text();
  assert.match(html, /<h1>Let's try that again<\/h1>/);
  assert.match(html, /This page was open for a while, so we could not send your form\. Nothing was sent or charged\./);
  assert.match(html, /<a class="btn btn-primary" href="\/account\/settings\?tab=sizes">Go back<\/a>/);
  const row = db.sql.prepare(`SELECT nail_sizes FROM users WHERE id = ?`).get(userId) as { nail_sizes: string | null };
  assert.equal(row.nail_sizes, null);
  // A Referer from another site goes back to the homepage.
  assert.match(await (await post('https://elsewhere.example/x')).text(), /href="\/">Go back<\/a>/);
});

// Catches the page scripts losing the JSON 403 they read their own error message from.
test('a script caller still gets the JSON 403', async () => {
  for (const headers of [{ 'x-csrf-token': 'wrong', accept: BROWSER }, { accept: 'application/json' }]) {
    const res = await fetchPage('/account/settings', {
      method: 'POST', body: '{}',
      headers: { ...headers, 'content-type': 'application/json', cookie: '__Host-csrf=currentcookie' },
    });
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: 'CSRF token missing or invalid' });
  }
});
