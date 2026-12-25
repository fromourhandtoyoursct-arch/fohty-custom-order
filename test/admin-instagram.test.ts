// The studio Instagram page GET /admin/instagram and its Hide or Show POST (#33, src/routes/admin.tsx,
// src/lib/instagram.ts studioPosts and setPostChoice), through the whole Worker (src/index.ts): its CSRF
// and session middleware and its 404 page, over the in-memory D1 with the real migrations.
// Imports the loader hooks first, so it also runs alone with `node --test`.
import '../scripts/ts-hooks.mjs';
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { memoryDb, signIn } from './helpers/memory-db.ts';
import { memoryKv } from './helpers/memory-kv.ts';

const { default: worker } = await import('../src/index.ts');
const { STUDIO_EMAIL } = await import('../src/lib/admin.ts');
const { syncInstagram, SYNC_STATE_KEY } = await import('../src/lib/instagram.ts');

const ORIGIN = 'https://shop.example.test';
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

let sql: DatabaseSync;
let kv: ReturnType<typeof memoryKv>;
let env: Record<string, unknown>;
let studio: string;
let customer: string;
const realFetch = globalThis.fetch;

beforeEach(async () => {
  const m = memoryDb();
  sql = m.sql;
  // A fresh catalog snapshot keeps getCatalog off Square for the homepage.
  const snap = { schemaVersion: 2, version: 1, fetchedAt: Date.now(), items: [], categories: [], imageById: {} };
  kv = memoryKv({ 'catalog:current': JSON.stringify(snap) });
  env = {
    DB: m.db, CACHE: kv, SITE_ORIGIN: ORIGIN, SQUARE_LOCATION_ID: 'L1',
    EMAIL_FROM_NAME: 'From Our Hand To Yours', INSTAGRAM_TOKEN: 'IGTOKEN',
  };
  studio = (await signIn(sql, STUDIO_EMAIL)).token;
  customer = (await signIn(sql, 'customer@example.test')).token;
});
afterEach(() => { globalThis.fetch = realFetch; });

const cookie = (session?: string) => `__Host-csrf=fixedcsrftoken${session ? `; __Host-session=${session}` : ''}`;

async function get(path: string, session?: string) {
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { headers: { cookie: cookie(session) } }), env as never, ctx);
  return { status: res.status, cache: res.headers.get('cache-control'), body: await res.text() };
}

/** The Hide or Show form as the page submits it; csrf is the _csrf field (the cookie holds fixedcsrftoken). */
async function choose(id: string, choice: string, session?: string, csrf: string | null = 'fixedcsrftoken') {
  const body = new URLSearchParams({ choice, ...(csrf === null ? {} : { _csrf: csrf }) });
  const res = await worker.fetch(new Request(`${ORIGIN}/admin/instagram/${id}`, {
    method: 'POST', body, headers: { cookie: cookie(session), 'content-type': 'application/x-www-form-urlencoded' },
  }), env as never, ctx);
  return { status: res.status, location: res.headers.get('location') };
}

/** Posted on day `day` of November 2026, 17:00 UTC. */
function add(id: string, day: number, o: { caption?: string | null; auto?: 0 | 1; choice?: 'hide' | 'show' | null; type?: string; image?: null } = {}) {
  sql.prepare(`INSERT INTO instagram_posts (id, permalink, media_type, image_url, caption, posted_at, auto_hidden, choice, synced_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`).run(
    id, `https://www.instagram.com/p/${id}/`, o.type ?? 'IMAGE', o.image === null ? null : `https://scontent.cdninstagram.com/${id}.jpg`,
    o.caption ?? null, Date.UTC(2026, 10, day, 17) / 1000, o.auto ?? 0, o.choice ?? null,
  );
}
const choiceOf = (id: string) => (sql.prepare(`SELECT choice FROM instagram_posts WHERE id = ?`).get(id) as { choice: string | null }).choice;
/** The one post card on the studio page that holds `id`. */
const card = (body: string, id: string) => body.match(new RegExp(`<article class="adm-order adm-ig-post">(?:(?!</article>)[^])*?/p/${id}/[^]*?</article>`))?.[0] ?? '';
const tileIds = (body: string) => [...body.matchAll(/<a class="ig-tile" href="https:\/\/www\.instagram\.com\/p\/([^/]+)\/"/g)].map((m) => m[1]);

// Catches: the page or its POST shown or obeyed for a signed-out visitor or a customer (a login
// redirect, a 403 or any page that differs from the plain 404 hints the page exists), and a Hide
// or Show from them changing the post anyway.
test('/admin/instagram and its POST are the plain 404 for a signed-out visitor and a customer', async () => {
  add('SECRETPOST', 1, { caption: 'New set' });
  for (const [who, session] of [['signed out', undefined], ['customer', customer]] as const) {
    const unknown = await get('/no-such-page', session);
    const page = await get('/admin/instagram', session);
    assert.equal(unknown.status, 404, `${who}: /no-such-page`);
    assert.deepEqual({ ...page, body: page.body.replaceAll('/admin/instagram', '/no-such-page') }, unknown, `${who}: GET /admin/instagram differs from /no-such-page`);
    assert.equal((await choose('SECRETPOST', 'hide', session)).status, 404, `${who}: POST /admin/instagram/SECRETPOST`);
  }
  assert.equal(choiceOf('SECRETPOST'), null, 'a refused POST changed the choice');
});

// Catches: a Hide or Show saved without the CSRF check (a missing or wrong _csrf field), and a
// choice other than hide or show, or an unknown post id, saved or answered as done.
test('a studio POST without a valid CSRF token, with a bad choice or for no such post is refused', async () => {
  add('P1', 1);
  assert.equal((await choose('P1', 'hide', studio, null)).status, 403, 'POST with no _csrf');
  assert.equal((await choose('P1', 'hide', studio, 'wrongtoken')).status, 403, 'POST with a wrong _csrf');
  assert.equal((await choose('P1', 'maybe', studio)).status, 404, 'POST choice=maybe');
  assert.equal((await choose('NOPE', 'hide', studio)).status, 404, 'POST for an unknown post');
  assert.equal(choiceOf('P1'), null, 'a refused POST changed the choice');
  assert.deepEqual(await choose('P1', 'hide', studio), { status: 303, location: '/admin/instagram' });
  assert.equal(choiceOf('P1'), 'hide');
});

// Catches: posts listed oldest first, a post missing its picture, date or caption start, a long
// caption not cut, caption text rendered as HTML, the wrong Showing or Hidden (or "looks like an
// event" on a post the studio chose), a form with the wrong button or no _csrf, a cached page,
// and /admin/orders not linking here.
test('the studio page lists every post newest first with picture, date, caption start, state and one button', async () => {
  const long = `<b>Spring</b> ${'nails '.repeat(30)}END`;
  add('NEW', 4, { caption: long });
  add('EVT', 3, { caption: 'Pop-up Saturday', auto: 1 });
  add('MINE', 2, { caption: 'Market day', auto: 1, choice: 'show' });
  add('HID', 1, { caption: 'Plain set', choice: 'hide', type: 'VIDEO' });
  const page = await get('/admin/instagram', studio);
  assert.equal(page.status, 200);
  assert.equal(page.cache, 'no-store');
  const at = ['NEW', 'EVT', 'MINE', 'HID'].map((id) => page.body.indexOf(`/p/${id}/`));
  assert.ok(at.every((i) => i >= 0), `a post is missing: ${at}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'posts are not newest first');

  const expect = { NEW: ['Showing', 'Hide'], EVT: ['Hidden, looks like an event', 'Show'], MINE: ['Showing', 'Hide'], HID: ['Hidden', 'Show'] };
  for (const [id, [state, button]] of Object.entries(expect)) {
    const c = card(page.body, id);
    assert.match(c, new RegExp(`<img src="https://scontent\\.cdninstagram\\.com/${id}\\.jpg"`), `${id}: picture`);
    assert.match(c, new RegExp(`<p class="adm-ig-state">${state}</p>`), `${id}: state`);
    assert.match(c, new RegExp(`<form class="adm-status" method="post" action="/admin/instagram/${id}">\\s*<input type="hidden" name="_csrf" value="fixedcsrftoken">\\s*<input type="hidden" name="choice" value="${button.toLowerCase()}">\\s*<button type="submit" class="btn btn-secondary btn-sm">${button}</button>`), `${id}: ${button} form`);
    assert.equal(c.match(/<button/g)?.length, 1, `${id}: one button`);
  }
  assert.match(card(page.body, 'NEW'), /<p class="adm-ig-date">November 4, 2026 \(post\)<\/p>/);
  assert.match(card(page.body, 'HID'), /<p class="adm-ig-date">November 1, 2026 \(reel\)<\/p>/);
  const caption = card(page.body, 'NEW').match(/<p class="adm-ig-caption">([^<]*)<\/p>/)?.[1] ?? '';
  assert.ok(caption.startsWith('&lt;b&gt;Spring&lt;/b&gt; nails') && caption.endsWith('...') && !caption.includes('END'), `caption start: ${caption}`);
  assert.match((await get('/admin/orders', studio)).body, /<a class="btn btn-secondary btn-sm" href="\/admin\/instagram">Instagram posts<\/a>/);
});

// Catches: the studio page saying "Showing" for a post the homepage leaves out because Instagram
// sent no picture (a reel with no thumbnail_url), as when it restated only the choice part of the rule.
test('a post with no picture reads Hidden on the studio page, as the homepage leaves it out', async () => {
  add('NOPIC', 2, { type: 'VIDEO', image: null });
  add('PIC', 1);
  assert.deepEqual(tileIds((await get('/')).body), ['PIC'], 'homepage tiles');
  const c = card((await get('/admin/instagram', studio)).body, 'NOPIC');
  assert.match(c, /<span class="adm-ig-nopic">No picture<\/span>/);
  assert.match(c, /<p class="adm-ig-state">Hidden, no picture from Instagram<\/p>/);
  // Hide still saves the studio's choice, so the post stays off once Instagram sends a picture.
  assert.match(c, /name="choice" value="hide">\s*<button type="submit" class="btn btn-secondary btn-sm">Hide<\/button>/);
});

// Catches: the page silent when INSTAGRAM_TOKEN is not set or when Instagram refused captions (so
// events are not spotted), and the last good sync's date missing, or replaced by a later failure's.
test('the studio page says when Instagram is not connected, when captions were refused, and the last good sync', async () => {
  const fresh = await get('/admin/instagram', studio);
  assert.match(fresh.body, /No good sync yet\./);
  assert.doesNotMatch(fresh.body, /not connected|did not send captions/);

  kv.data.set(SYNC_STATE_KEY, JSON.stringify({
    lastGoodAt: '2026-12-20T18:30:00.000Z', captionsSent: false, lastError: 'instagram media page 1: HTTP 500', lastErrorAt: '2026-12-25T12:00:00.000Z',
  }));
  delete env.INSTAGRAM_TOKEN;
  const page = (await get('/admin/instagram', studio)).body;
  assert.match(page, /Instagram is not connected yet\./);
  assert.match(page, /Instagram did not send captions, so events are not spotted automatically\. Use Hide\./);
  assert.match(page, /Last good sync: Dec 20, 2026 1:30\s*PM EST/);
});

/** A one-page Instagram media answer and token refresh, for syncInstagram. */
function stubInstagram(items: Record<string, string>[]) {
  // stub: Instagram's two endpoints answered in-process, so the sync runs without the network.
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname === '/refresh_access_token') return Response.json({ access_token: 'refreshed', token_type: 'bearer', expires_in: 5184000 });
    assert.equal(url.pathname, '/me/media', `unexpected fetch ${url.pathname}`);
    return Response.json({ data: items });
  }) as typeof fetch;
}

// Catches: a Show on a post spotted as an event not reaching the homepage, the next sync putting
// the event hiding back over the studio's Show, and a Hide on a normal post that still shows on the
// homepage or on the Show more route (/instagram).
test('Show brings back a pop-up post past the next sync, and Hide keeps a normal post off the homepage and Show more', async () => {
  const item = (id: string, day: number, caption: string) => ({
    id, media_type: 'IMAGE', media_url: `https://scontent.cdninstagram.com/${id}.jpg`,
    permalink: `https://www.instagram.com/p/${id}/`, timestamp: `2026-11-${String(day).padStart(2, '0')}T17:00:00+0000`, caption,
  });
  stubInstagram([item('POPUP', 20, 'Our pop-up is this Saturday!'), item('NORMAL', 10, 'New spring set')]);
  assert.equal((await syncInstagram(env as never, new Date('2026-12-25T12:00:00Z')) as { ok?: boolean }).ok, true);
  const home = async () => tileIds((await get('/')).body);
  // The Show more page after POPUP: the one NORMAL would be on.
  const showMore = `/instagram?t=${Date.UTC(2026, 10, 20, 17) / 1000}&id=POPUP`;

  assert.match(card((await get('/admin/instagram', studio)).body, 'POPUP'), /Hidden, looks like an event/);
  assert.deepEqual(await home(), ['NORMAL'], 'the pop-up post is not hidden');

  assert.equal((await choose('POPUP', 'show', studio)).status, 303);
  assert.deepEqual(await home(), ['POPUP', 'NORMAL'], 'Show did not bring the pop-up post back');
  assert.equal((await syncInstagram(env as never, new Date('2026-12-25T13:00:00Z')) as { ok?: boolean }).ok, true);
  assert.deepEqual(await home(), ['POPUP', 'NORMAL'], 'the next sync undid the Show');
  assert.match(card((await get('/admin/instagram', studio)).body, 'POPUP'), /<p class="adm-ig-state">Showing<\/p>/);

  assert.deepEqual(tileIds((await get(showMore)).body), ['NORMAL'], 'Show more before Hide');
  assert.equal((await choose('NORMAL', 'hide', studio)).status, 303);
  assert.deepEqual(await home(), ['POPUP'], 'Hide left the post on the homepage');
  assert.deepEqual(tileIds((await get(showMore)).body), [], 'Hide left the post on the Show more route');
});
