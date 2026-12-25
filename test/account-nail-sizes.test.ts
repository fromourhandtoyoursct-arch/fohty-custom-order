// The "My nail sizes" card in account Settings (#40): GET /account/settings shows it filled with the
// saved sizes, and POST /account/settings saves only the signed-in user's users.nail_sizes. Runs
// through the Worker (src/index.ts) over the in-memory D1, so the real csrf middleware and session
// lookup run, as test/account-quiz-subscriptions.test.ts does.
// Imports the loader hooks first, so it also runs alone with `node --test`.
import '../scripts/ts-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { addUser, memoryDb, signIn } from './helpers/memory-db.ts';

const { default: worker } = await import('../src/index.ts');

const ORIGIN = 'https://shop.example.test';
const CSRF = 'fixedcsrftoken';
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

const db = memoryDb();
const env = { DB: db.db, CACHE: { get: async () => null }, SITE_ORIGIN: ORIGIN };
const cookie = (session?: string) => `__Host-csrf=${CSRF}${session ? `; __Host-session=${session}` : ''}`;

function fetchPage(path: string, init: RequestInit = {}) {
  return worker.fetch(new Request(`${ORIGIN}${path}`, init), env as never, ctx);
}

/** Posts the Settings card as the page sends it: the token, the hidden mode field and the given selects. */
function save(fields: Record<string, string>, opts: { session?: string; csrf?: string | null } = {}) {
  const body = new URLSearchParams({ nail_sizes: 'known', ...fields });
  if (opts.csrf !== null) body.set('_csrf', opts.csrf ?? CSRF);
  return fetchPage('/account/settings', {
    method: 'POST', body, redirect: 'manual',
    headers: { cookie: cookie(opts.session), 'content-type': 'application/x-www-form-urlencoded' },
  });
}

const saved = (sql: DatabaseSync, id: number) =>
  (sql.prepare(`SELECT nail_sizes FROM users WHERE id = ?`).get(id) as { nail_sizes: string | null }).nail_sizes;
const setSaved = (sql: DatabaseSync, id: number, v: unknown) =>
  sql.prepare(`UPDATE users SET nail_sizes = ? WHERE id = ?`).run(v === null ? null : JSON.stringify(v), id);

// Catches: the card missing, out of place (before the email card), without the CSRF token, the mode
// field or the script that opens the right hand's row, or the saved sizes not filled in.
test('GET /account/settings shows "My nail sizes" under the email card, filled with saved sizes', async () => {
  const { userId, token } = await signIn(db.sql, 'gia@example.test');
  setSaved(db.sql, userId, { left: ['L', '', 'M', 'S', 'XS'], right: ['XL', 'M', '', '', ''] });
  const res = await fetchPage('/account/settings', { headers: { cookie: cookie(token) } });
  assert.equal(res.status, 200);
  const page = await res.text();
  const card = page.slice(page.indexOf('My nail sizes'));
  assert.ok(page.indexOf('<span>Member since</span>') < page.indexOf('My nail sizes'), 'under the email card');
  assert.match(card, /<form class="acct-profile-card acct-sizes-card" method="post" action="\/account\/settings">\s*<input type="hidden" name="_csrf" value="fixedcsrftoken">\s*<input type="hidden" name="nail_sizes" value="known">/);
  assert.match(card, /<p class="sz-t">We use these for your custom and monthly sets\.<\/p>/);
  assert.match(card, /<select name="size_left_thumb">\s*<option value="">Select<\/option>\s*<option>XS<\/option><option>S<\/option><option>M<\/option><option selected>L<\/option><option>XL<\/option>/);
  assert.match(card, /<select name="size_left_pointer">\s*<option value="">Select<\/option>\s*(<option>[A-Z]+<\/option>){5}\s*<\/select>/, 'an empty finger selects nothing');
  assert.match(card, /<select name="size_right_thumb">[^]*?<option selected>XL<\/option>/);
  assert.match(card, /<p class="sz-hand" data-sz-hand>Left hand<\/p>/);
  assert.match(card, /<div class="sz-right" data-sz-right>/);
  assert.match(card, /data-sz-differ checked> My left and right hands are different<\/label>/);
  assert.match(card, /<button type="submit" class="btn btn-primary btn-sm">Save my sizes<\/button>/);
  assert.match(page, /<script src="\/js\/nail-sizes\.js" defer><\/script>/);
  assert.doesNotMatch(card, /Your sizes are saved/);
});

// Catches: another account's row changed, a size outside XS to XL kept, the right hand kept without the
// checkbox, or no saved message after the redirect.
test('saving changes only the signed-in user, drops bad sizes and shows the saved message', async () => {
  const { userId, token } = await signIn(db.sql, 'hana@example.test');
  const other = addUser(db.sql, 'ivy@example.test');
  setSaved(db.sql, other, { left: ['S', 'S', 'S', 'S', 'S'], right: null });
  const res = await save({ size_left_thumb: 'L', size_left_pointer: 'XXL', size_left_ring: 'M', size_right_thumb: 'XL' }, { session: token });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/account/settings?saved=sizes#nail-sizes');
  assert.deepEqual(JSON.parse(String(saved(db.sql, userId))), { left: ['L', '', '', 'M', ''], right: null });
  assert.deepEqual(JSON.parse(String(saved(db.sql, other))), { left: ['S', 'S', 'S', 'S', 'S'], right: null });
  const page = await (await fetchPage('/account/settings?saved=sizes', { headers: { cookie: cookie(token) } })).text();
  assert.match(page, /<p class="acct-profile-note" role="status">Your sizes are saved\.<\/p>/);
});

// Catches: all fingers empty kept as an empty answer (or left unchanged) in place of clearing the sizes.
test('saving with every finger empty clears the saved sizes', async () => {
  const { userId, token } = await signIn(db.sql, 'jo@example.test');
  setSaved(db.sql, userId, { left: ['M', 'M', 'M', 'M', 'M'], right: null });
  const res = await save({ sizes_differ: '1', size_left_thumb: '', size_right_thumb: '' }, { session: token });
  assert.equal(res.status, 303);
  assert.equal(saved(db.sql, userId), null);
});

// Catches: a post with no token or a wrong one saving anyway.
test('a post without a valid CSRF token is refused and changes nothing', async () => {
  const { userId, token } = await signIn(db.sql, 'kim@example.test');
  const before = { left: ['M', '', '', '', ''], right: null };
  setSaved(db.sql, userId, before);
  for (const csrf of [null, 'wrongtoken']) {
    const res = await save({ size_left_thumb: 'XS' }, { session: token, csrf });
    assert.equal(res.status, 403, `csrf ${csrf}`);
  }
  assert.deepEqual(JSON.parse(String(saved(db.sql, userId))), before);
});

// Catches: a signed-out post saving on some row, or sent to a sign-in page that cannot return to a page.
test('a signed-out post is sent to sign in and changes nothing', async () => {
  const rows = () => db.sql.prepare(`SELECT id, nail_sizes FROM users ORDER BY id`).all();
  const before = rows();
  const res = await save({ size_left_thumb: 'XS' });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/login?return_to=%2Faccount%2Fsettings');
  assert.deepEqual(rows(), before);
});

// Catches: the heading's top margin lost to the later `.acct-activity-head { margin: 0 0 16px }`
// (a one-class rule earlier in the file), so "My nail sizes" sits against Sign out. Reads the
// stylesheet text: the tests have no layout engine to compute the margin.
test('global.css gives "My nail sizes" a top margin that beats .acct-activity-head', () => {
  const css = readFileSync(new URL('../public/global.css', import.meta.url), 'utf8');
  assert.match(css, /\n\.acct-activity-head \{[^}]*margin: 0 0 16px;/, 'the rule this one must beat');
  assert.match(css, /\n\.acct-activity-head\.acct-sizes-head \{ margin-top: 32px; \}/);
  assert.doesNotMatch(css, /\n\.acct-sizes-head \{/, 'a one-class rule loses to the later .acct-activity-head');
});
