// The hourly Instagram sync (src/lib/instagram.ts syncInstagram, #33): paged reads into D1
// instagram_posts, event spotting, the weekly token refresh and what a failure keeps.
// Instagram is a fetch stub over `pages`; D1 is node:sqlite with the real migrations.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { memoryDb } from './helpers/memory-db.ts';
import { memoryKv } from './helpers/memory-kv.ts';
import { syncInstagram, isEventCaption, TOKEN_KEY, SYNC_STATE_KEY, type SyncState } from '../src/lib/instagram.ts';
import { sha256Hex } from '../src/lib/crypto.ts';

const SECRET = 'IGSECRET-original-token';
const T0 = new Date('2026-12-25T12:00:00Z');
const hours = (n: number) => new Date(T0.getTime() + n * 3600_000);

type Raw = Record<string, string>;
const post = (id: string, extra: Raw = {}): Raw => ({
  id, media_type: 'IMAGE', media_url: `https://scontent.cdninstagram.com/${id}.jpg`, permalink: `https://www.instagram.com/p/${id}/`,
  timestamp: '2026-12-01T12:00:00+0000', caption: `New set ${id}`, ...extra,
});

let pages: Raw[][];
let refuseCaption: boolean;
let failMediaPage: number | null;
let endlessPages: boolean;
let refreshAnswer: 'ok' | 'fail' | 'throw';
let refreshes: string[];
let mediaTokens: string[];
let mediaFields: string[];
let errors: string[];
let sql: DatabaseSync;
let kv: ReturnType<typeof memoryKv>;
let env: Record<string, unknown>;

const realFetch = globalThis.fetch;
const realError = console.error;
beforeEach(() => {
  pages = [];
  refuseCaption = false;
  failMediaPage = null;
  endlessPages = false;
  refreshAnswer = 'ok';
  refreshes = [];
  mediaTokens = [];
  mediaFields = [];
  errors = [];
  const mem = memoryDb();
  sql = mem.sql;
  kv = memoryKv();
  env = { DB: mem.db, CACHE: kv, INSTAGRAM_TOKEN: SECRET };
  console.error = (...a: unknown[]) => { errors.push(a.map(String).join(' ')); };
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const token = url.searchParams.get('access_token') ?? '';
    if (url.pathname === '/refresh_access_token') {
      refreshes.push(token);
      // A network failure whose message echoes the URL, token and all.
      if (refreshAnswer === 'throw') throw new TypeError(`fetch failed: ${url}`);
      if (refreshAnswer === 'fail') return Response.json({ error: { message: 'Invalid OAuth access token', code: 190 } }, { status: 400 });
      return Response.json({ access_token: `refreshed-${refreshes.length}`, token_type: 'bearer', expires_in: 5184000 });
    }
    assert.equal(url.pathname, '/me/media');
    mediaTokens.push(token);
    const page = Number(url.searchParams.get('after') ?? '0');
    if (page === 0) mediaFields.push(url.searchParams.get('fields') ?? '');
    const fields = page === 0 ? url.searchParams.get('fields')! : mediaFields.at(-1)!;
    if (refuseCaption && fields.split(',').includes('caption')) {
      return Response.json({ error: { message: '(#100) Tried accessing nonexisting field (caption) on node type (Media)', code: 100 } }, { status: 400 });
    }
    if (page === failMediaPage) throw new TypeError(`fetch failed: ${url}`);
    const data = (pages[page] ?? []).map((p) => (fields.includes('caption') ? p : Object.fromEntries(Object.entries(p).filter(([k]) => k !== 'caption'))));
    const more = endlessPages || page + 1 < pages.length;
    const next = new URL(url);
    next.searchParams.set('after', String(page + 1));
    return Response.json({ data, ...(more ? { paging: { next: String(next) } } : {}) });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
});

const rows = () => sql.prepare(`SELECT * FROM instagram_posts ORDER BY id`).all() as Record<string, unknown>[];
const row = (id: string) => sql.prepare(`SELECT * FROM instagram_posts WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
const state = async () => (await kv.get(SYNC_STATE_KEY, { type: 'json' })) as SyncState;
const sync = (at = T0) => syncInstagram(env as never, at);

test('several pages: every post and reel is saved, and a second sync adds no duplicate (bug: only page 1 read, or a re-sync inserting again)', async () => {
  pages = [[post('a'), post('b')], [post('c', { media_type: 'VIDEO', thumbnail_url: 'https://x.cdninstagram.com/c.jpg' })], [post('d')]];
  const first = await sync();
  assert.deepEqual(first, { ok: true, saved: 4, removed: 0, complete: true, captionsSent: true });
  // A plain INSERT fails this second sync on the primary key, so its answer is checked too.
  assert.deepEqual(await sync(hours(1)), { ok: true, saved: 4, removed: 0, complete: true, captionsSent: true });
  assert.deepEqual(rows().map((r) => r.id), ['a', 'b', 'c', 'd']);
  assert.equal(rows().find((r) => r.id === 'a')!.posted_at, Date.parse('2026-12-01T12:00:00Z') / 1000);
});

test('a reel stores its thumbnail_url, a missing media_url is handled, and each sync replaces the links (bug: a reel saved with its video link, or an expired link kept)', async () => {
  pages = [[
    post('reel', { media_type: 'VIDEO', media_url: 'https://x.cdninstagram.com/reel.mp4', thumbnail_url: 'https://x.cdninstagram.com/reel-cover.jpg' }),
    post('licensed', { media_type: 'VIDEO' }),
  ]];
  delete pages[0][1].media_url; // a video with licensed audio: no media_url, here no cover either
  await sync();
  assert.equal(row('reel')!.image_url, 'https://x.cdninstagram.com/reel-cover.jpg');
  assert.equal(row('licensed')!.image_url, null);
  pages = [[post('reel', { media_type: 'VIDEO', thumbnail_url: 'https://x.cdninstagram.com/reel-cover-2.jpg' }), post('licensed', { media_type: 'VIDEO', thumbnail_url: 'https://x.cdninstagram.com/l.jpg' })]];
  await sync(hours(1));
  assert.equal(row('reel')!.image_url, 'https://x.cdninstagram.com/reel-cover-2.jpg');
  assert.equal(row('licensed')!.image_url, 'https://x.cdninstagram.com/l.jpg');
});

test('a post Instagram sends with no permalink (copyrighted material) is saved without one (bug: that one post fails every hourly sync)', async () => {
  pages = [[post('a'), post('9', { media_type: 'VIDEO', thumbnail_url: 'https://x.cdninstagram.com/9.jpg' })]];
  delete pages[0][1].permalink;
  assert.deepEqual(await sync(), { ok: true, saved: 2, removed: 0, complete: true, captionsSent: true });
  assert.equal(row('9')!.permalink, null);
});

test('a refused caption field: the sync reads again without it and records that captions were not sent (bug: a refused field fails every sync)', async () => {
  refuseCaption = true;
  pages = [[post('a', { caption: 'Pop-up this Saturday' })]];
  const res = await sync();
  assert.deepEqual(res, { ok: true, saved: 1, removed: 0, complete: true, captionsSent: false });
  assert.equal(mediaFields.length, 2);
  assert.ok(!mediaFields[1].split(',').includes('caption'));
  assert.equal(row('a')!.caption, null);
  assert.equal(row('a')!.auto_hidden, 0);
  assert.equal((await state()).captionsSent, false);
});

test('an event word or phrase in the caption, any case and whole word, saves the post auto_hidden (bug: events shown, or "eventually" hidden)', async () => {
  pages = [[
    post('popup', { caption: 'Our POP-UP at the library!' }),
    post('fair', { caption: 'See you at the craft\nfair' }),
    post('normal', { caption: 'A new set of three in sage green' }),
    post('word', { caption: 'Eventually we restocked the popups' }),
  ]];
  await sync();
  assert.equal(row('popup')!.auto_hidden, 1);
  assert.equal(row('fair')!.auto_hidden, 1);
  assert.equal(row('normal')!.auto_hidden, 0);
  assert.equal(row('word')!.auto_hidden, 0);
  assert.equal(isEventCaption('Save the Date: Dec 6'), true);
  assert.equal(isEventCaption(null), false);
});

test('a sync never changes a saved choice (bug: the next sync undoes the studio Show or Hide)', async () => {
  pages = [[post('a', { caption: 'pop-up' }), post('b')]];
  await sync();
  sql.prepare(`UPDATE instagram_posts SET choice = 'show' WHERE id = 'a'`).run();
  sql.prepare(`UPDATE instagram_posts SET choice = 'hide' WHERE id = 'b'`).run();
  // A failed second sync would leave the choices alone too, so it must succeed for this to prove anything.
  assert.equal((await sync(hours(1))).ok, true);
  assert.equal(row('a')!.choice, 'show');
  assert.equal(row('a')!.auto_hidden, 1);
  assert.equal(row('b')!.choice, 'hide');
});

test('a post deleted on Instagram is removed only after a complete sync, never after a partial or failed one (bug: a cut-off read wipes the feed)', async () => {
  pages = [[post('a'), post('gone')], [post('b')]];
  await sync();
  pages = [[post('a')], [post('b')]];
  failMediaPage = 1;
  assert.equal((await sync(hours(1))).ok, false);
  assert.ok(row('gone'), 'a failed sync removed a post');
  failMediaPage = null;
  endlessPages = true;
  const partial = await sync(hours(2));
  assert.equal(partial.ok && partial.complete, false);
  assert.ok(row('gone'), 'a partial sync removed a post');
  endlessPages = false;
  assert.deepEqual(await sync(hours(3)), { ok: true, saved: 2, removed: 1, complete: true, captionsSent: true });
  assert.deepEqual(rows().map((r) => r.id), ['a', 'b']);
});

test('the token is refreshed weekly and kept in KV with the SHA-256 of the secret, and a newly set secret wins (bug: a stale stored token beats a new secret)', async () => {
  pages = [[post('a')]];
  await sync();
  assert.deepEqual(refreshes, [SECRET]);
  const stored = JSON.parse(kv.data.get(TOKEN_KEY)!);
  assert.deepEqual(stored, { token: 'refreshed-1', secretSha256: await sha256Hex(SECRET), refreshedAt: T0.getTime() / 1000 });
  await sync(hours(6 * 24));
  assert.deepEqual(refreshes, [SECRET], 'refreshed before a week passed');
  assert.equal(mediaTokens.at(-1), 'refreshed-1');
  await sync(hours(7 * 24));
  assert.deepEqual(refreshes, [SECRET, 'refreshed-1']);
  assert.equal(mediaTokens.at(-1), 'refreshed-2');
  env.INSTAGRAM_TOKEN = 'IGSECRET-new-token';
  await sync(hours(7 * 24 + 1));
  assert.equal(refreshes.at(-1), 'IGSECRET-new-token');
  assert.equal(JSON.parse(kv.data.get(TOKEN_KEY)!).secretSha256, await sha256Hex('IGSECRET-new-token'));
});

test('a failed token refresh keeps every post, still syncs with the old token, and logs an error without the token (bug: a refresh error leaks the token or stops the sync)', async () => {
  pages = [[post('a'), post('b')]];
  await sync();
  refreshAnswer = 'throw';
  const res = await sync(hours(8 * 24));
  assert.equal(res.ok, true);
  assert.equal(mediaTokens.at(-1), 'refreshed-1');
  assert.equal(rows().length, 2);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /instagram\.token-refresh\.failed/);
  assert.ok(!errors[0].includes('refreshed-1') && !errors[0].includes(SECRET), errors[0]);
  refreshAnswer = 'fail';
  await sync(hours(8 * 24 + 1));
  assert.match(errors[1], /instagram token refresh: HTTP 400 code 190/);
});

test('a failed sync keeps every post, records the date of the last good sync, and logs an error without the token (bug: a failure clears the feed or leaks the token)', async () => {
  pages = [[post('a')], [post('b')]];
  await sync();
  failMediaPage = 1;
  const res = await sync(hours(1));
  assert.equal(res.ok, false);
  assert.equal(rows().length, 2);
  const s = await state();
  assert.equal(s.lastGoodAt, T0.toISOString());
  assert.equal(s.lastErrorAt, hours(1).toISOString());
  assert.equal(errors.length, 1);
  assert.match(errors[0], /instagram\.sync\.failed/);
  for (const text of [errors[0], JSON.stringify(s)]) {
    assert.ok(!text.includes('refreshed-1') && !text.includes(SECRET), text);
  }
});

test('with no INSTAGRAM_TOKEN the sync does nothing and does not fail (bug: an unset secret throws or calls Instagram)', async () => {
  delete env.INSTAGRAM_TOKEN;
  assert.deepEqual(await sync(), { skipped: 'no-token' });
  assert.equal(refreshes.length + mediaTokens.length, 0);
  assert.equal(kv.data.size, 0);
  assert.equal(errors.length, 0);
});
