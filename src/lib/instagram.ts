/**
 * The studio's Instagram posts and reels (#33): an hourly copy into D1 instagram_posts
 * (migrations/0012_instagram_posts.sql), with the long-lived token refreshed weekly.
 *
 * Instagram API with Instagram Login: GET graph.instagram.com/me/media (all pages) and
 * GET graph.instagram.com/refresh_access_token (grant_type=ig_refresh_token). The owner
 * sets the token as the Worker secret INSTAGRAM_TOKEN; a refreshed one is kept in CACHE KV
 * with the SHA-256 of the secret it came from, so a newly set secret always wins.
 * No log line, error or KV state but the token record holds a token.
 */
import type { Env } from '../types';
import { sha256Hex } from './crypto';

/** Captions that read as an event: whole word or phrase, any case. The owner's choice beats it. */
export const EVENT_WORDS = [
  'event', 'events', 'bazaar', 'pop up', 'pop-up', 'popup', 'vendor', 'vendors',
  'craft fair', 'market day', 'come see us', 'join us', 'save the date',
];

const EVENT_RE = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${EVENT_WORDS.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')).join('|')})(?![\\p{L}\\p{N}])`,
  'iu',
);

export function isEventCaption(caption: string | null): boolean {
  return caption !== null && EVENT_RE.test(caption);
}

/** CACHE KV: the refreshed token, and what the last sync found (for the studio page). */
export const TOKEN_KEY = 'instagram:token';
export const SYNC_STATE_KEY = 'instagram:sync';

interface TokenRecord { token: string; secretSha256: string; refreshedAt: number }
export interface SyncState {
  /** ISO time of the last complete or partial sync that saved posts; null before the first. */
  lastGoodAt: string | null;
  /** false when Instagram refused the caption field on the last good sync. */
  captionsSent: boolean | null;
  lastError: string | null;
  lastErrorAt: string | null;
}

const API = 'https://graph.instagram.com';
const REFRESH_EVERY_SEC = 7 * 24 * 3600;
/** Pages read per sync; more leaves the sync partial, so nothing is removed. */
const MAX_PAGES = 50;
const FIELDS = ['id', 'media_type', 'media_url', 'thumbnail_url', 'permalink', 'timestamp'];

interface MediaItem {
  id: string; permalink: string | null; media_type: string; image_url: string | null; caption: string | null; posted_at: number;
}

class CaptionRefused extends Error {}

/** Every token value removed from a message, as a fetch failure may echo its URL. */
function scrub(message: string, tokens: string[]): string {
  return tokens.filter(Boolean).flatMap((t) => [t, encodeURIComponent(t)]).reduce((m, t) => m.split(t).join('[token]'), message);
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function apiError(res: Response, what: string): Promise<Error> {
  const body = (await res.json().catch(() => null)) as { error?: { code?: unknown; message?: unknown } } | null;
  const e = body?.error;
  if (res.status === 400 && e?.code === 100 && typeof e.message === 'string' && /\bcaption\b/.test(e.message)) {
    return new CaptionRefused(`${what}: caption field refused`);
  }
  return new Error(`${what}: HTTP ${res.status}${typeof e?.code === 'number' ? ` code ${e.code}` : ''}`);
}

/** "2026-12-01T12:00:00+0000" (Instagram's form) to unix seconds; anything else throws. */
function parseTimestamp(ts: string, id: string): number {
  const ms = Date.parse(ts.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  if (!Number.isFinite(ms)) throw new Error(`instagram media ${id}: bad timestamp`);
  return Math.floor(ms / 1000);
}

function toItem(raw: unknown, withCaption: boolean): MediaItem {
  const r = (raw ?? {}) as Record<string, unknown>;
  const id = typeof r.id === 'string' && r.id ? r.id : null;
  if (!id) throw new Error('instagram media: item with no id');
  // permalink is not required: Meta leaves it out of a post with copyrighted material.
  for (const f of ['media_type', 'timestamp']) {
    if (typeof r[f] !== 'string' || !r[f]) throw new Error(`instagram media ${id}: no ${f}`);
  }
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  const mediaType = r.media_type as string;
  // A reel or video shows its cover; media_url can be missing (video with licensed audio).
  const image = mediaType === 'VIDEO' ? str(r.thumbnail_url) : str(r.media_url) ?? str(r.thumbnail_url);
  return {
    id,
    permalink: str(r.permalink),
    media_type: mediaType,
    image_url: image,
    caption: withCaption ? str(r.caption) : null,
    posted_at: parseTimestamp(r.timestamp as string, id),
  };
}

/** All pages of the account's media; complete is false when MAX_PAGES ran out first. */
async function readMedia(token: string, withCaption: boolean): Promise<{ items: MediaItem[]; complete: boolean }> {
  const fields = withCaption ? [...FIELDS, 'caption'] : FIELDS;
  let url: string | null = `${API}/me/media?${new URLSearchParams({ fields: fields.join(','), limit: '100', access_token: token })}`;
  const items: MediaItem[] = [];
  for (let page = 0; page < MAX_PAGES && url; page++) {
    const res: Response = await fetch(url);
    if (!res.ok) throw await apiError(res, `instagram media page ${page + 1}`);
    const body = (await res.json()) as { data?: unknown; paging?: { next?: unknown } };
    if (!Array.isArray(body.data)) throw new Error(`instagram media page ${page + 1}: no data list`);
    for (const raw of body.data) items.push(toItem(raw, withCaption));
    const next = body.paging?.next;
    if (next === undefined) url = null;
    else if (typeof next === 'string' && next.startsWith(`${API}/`)) url = next;
    else throw new Error(`instagram media page ${page + 1}: next page is not on ${API}`);
  }
  return { items, complete: url === null };
}

/** The token to use: the refreshed one when it came from this secret, else the secret. */
async function currentToken(env: Env, secret: string, nowSec: number, tokens: string[]): Promise<string> {
  const secretSha256 = await sha256Hex(secret);
  const stored = (await env.CACHE.get(TOKEN_KEY, { type: 'json' })) as TokenRecord | null;
  const mine = stored && stored.secretSha256 === secretSha256 && typeof stored.token === 'string' ? stored : null;
  const token = mine?.token ?? secret;
  tokens.push(token);
  if (mine && nowSec - mine.refreshedAt < REFRESH_EVERY_SEC) return token;
  try {
    const res = await fetch(`${API}/refresh_access_token?${new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: token })}`);
    if (!res.ok) throw await apiError(res, 'instagram token refresh');
    const body = (await res.json()) as { access_token?: unknown };
    if (typeof body.access_token !== 'string' || !body.access_token) throw new Error('instagram token refresh: no access_token');
    tokens.push(body.access_token);
    const record: TokenRecord = { token: body.access_token, secretSha256, refreshedAt: nowSec };
    await env.CACHE.put(TOKEN_KEY, JSON.stringify(record));
    return body.access_token;
  } catch (err) {
    // The old token still works until it expires, so the sync goes on with it.
    console.error('instagram.token-refresh.failed', scrub(errorText(err), tokens));
    return token;
  }
}

/** What the last syncs found, for the studio page; all null before the first sync. */
export async function readState(env: Env): Promise<SyncState> {
  const s = (await env.CACHE.get(SYNC_STATE_KEY, { type: 'json' })) as SyncState | null;
  return s ?? { lastGoodAt: null, captionsSent: null, lastError: null, lastErrorAt: null };
}

export type PostChoice = 'hide' | 'show';
export interface StudioPost {
  id: string; permalink: string | null; media_type: string; image_url: string | null; caption: string | null;
  posted_at: number; auto_hidden: 0 | 1; choice: PostChoice | null;
  /** 1 when the homepage and Show more show the post (SHOWN_SQL). */
  showing: 0 | 1;
  /** 1 when the studio's choice, or with none the event check, lets it show (CHOSEN_SQL). */
  chosen: 0 | 1;
}

/** Shown by the studio's choice, or by no choice and not spotted as an event. */
const CHOSEN_SQL = `(choice = 'show' OR (choice IS NULL AND auto_hidden = 0))`;
/** The one rule for a post the site shows: CHOSEN_SQL, with a picture and a link. visiblePosts and studioPosts both read it. */
const SHOWN_SQL = `(image_url IS NOT NULL AND permalink IS NOT NULL AND ${CHOSEN_SQL})`;

/** Every saved post, newest first, for the studio page (/admin/instagram). The caller checks isStudioUser. */
export async function studioPosts(db: D1Database): Promise<StudioPost[]> {
  const { results } = await db.prepare(
    `SELECT id, permalink, media_type, image_url, caption, posted_at, auto_hidden, choice,
         ${SHOWN_SQL} AS showing, ${CHOSEN_SQL} AS chosen
       FROM instagram_posts ORDER BY posted_at DESC, id DESC`
  ).all<StudioPost>();
  return results;
}

/** The studio's Hide or Show on one post, which no sync changes; false when no post has that id. The caller checks isStudioUser. */
export async function setPostChoice(db: D1Database, id: string, choice: PostChoice): Promise<boolean> {
  const res = await db.prepare(`UPDATE instagram_posts SET choice = ? WHERE id = ?`).bind(choice, id).run();
  return (res.meta.changes ?? 0) > 0;
}

/** Tiles the homepage shows first, and each "Show more" adds. */
export const FEED_PAGE = 12;

export interface FeedPost { id: string; permalink: string; media_type: string; image_url: string; posted_at: number }
/** Where a Show more page starts: just after this post in newest-first order. */
export interface FeedCursor { posted_at: number; id: string }

/**
 * One page of the posts the site shows, newest first: those with a picture and a link, and
 * shown by the studio's choice, or by no choice and not spotted as an event. A page starts
 * after the cursor (the last tile already shown), not at a row count, so a post the sync adds
 * or the studio hides between two pages neither repeats a tile nor skips one. next is the
 * cursor of the following page, or null when this is the last.
 */
export async function visiblePosts(db: D1Database, after: FeedCursor | null): Promise<{ posts: FeedPost[]; next: FeedCursor | null }> {
  const { results } = await db.prepare(
    `SELECT id, permalink, media_type, image_url, posted_at FROM instagram_posts
       WHERE ${SHOWN_SQL}
         AND (?1 IS NULL OR posted_at < ?1 OR (posted_at = ?1 AND id < ?2))
       ORDER BY posted_at DESC, id DESC LIMIT ?3`
  ).bind(after?.posted_at ?? null, after?.id ?? null, FEED_PAGE + 1).all<FeedPost>();
  const posts = results.slice(0, FEED_PAGE);
  // A 13th row means this page is full, so its last tile is where the next one starts.
  const last = results.length > FEED_PAGE ? posts[FEED_PAGE - 1] : undefined;
  return { posts, next: last ? { posted_at: last.posted_at, id: last.id } : null };
}

export type SyncResult =
  | { skipped: 'no-token' }
  | { ok: true; saved: number; removed: number; complete: boolean; captionsSent: boolean }
  | { ok: false; error: string };

/**
 * One hourly sync. Saves every post (choice is never written), replaces picture links,
 * and removes a post gone from Instagram only after a complete read. A failure keeps every
 * saved post and the last good sync's date, and logs an error without the token.
 */
export async function syncInstagram(env: Env, now: Date): Promise<SyncResult> {
  const secret = env.INSTAGRAM_TOKEN;
  if (!secret) return { skipped: 'no-token' };
  const nowSec = Math.floor(now.getTime() / 1000);
  const tokens = [secret];
  try {
    const token = await currentToken(env, secret, nowSec, tokens);
    let captionsSent = true;
    let read;
    try {
      read = await readMedia(token, true);
    } catch (err) {
      if (!(err instanceof CaptionRefused)) throw err;
      captionsSent = false;
      read = await readMedia(token, false);
    }
    for (const p of read.items) {
      await env.DB.prepare(
        `INSERT INTO instagram_posts (id, permalink, media_type, image_url, caption, posted_at, auto_hidden, synced_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET permalink = excluded.permalink, media_type = excluded.media_type,
             image_url = excluded.image_url, caption = excluded.caption, posted_at = excluded.posted_at,
             auto_hidden = excluded.auto_hidden, synced_at = excluded.synced_at`
      ).bind(p.id, p.permalink, p.media_type, p.image_url, p.caption, p.posted_at, isEventCaption(p.caption) ? 1 : 0, nowSec).run();
    }
    let removed = 0;
    if (read.complete) {
      const res = await env.DB.prepare(`DELETE FROM instagram_posts WHERE synced_at < ?`).bind(nowSec).run();
      removed = res.meta.changes ?? 0;
    }
    const state: SyncState = { lastGoodAt: now.toISOString(), captionsSent, lastError: null, lastErrorAt: null };
    await env.CACHE.put(SYNC_STATE_KEY, JSON.stringify(state));
    return { ok: true, saved: read.items.length, removed, complete: read.complete, captionsSent };
  } catch (err) {
    const error = scrub(errorText(err), tokens);
    console.error('instagram.sync.failed', error);
    try {
      const state: SyncState = { ...(await readState(env)), lastError: error, lastErrorAt: now.toISOString() };
      await env.CACHE.put(SYNC_STATE_KEY, JSON.stringify(state));
    } catch (stateErr) {
      console.error('instagram.sync-state.failed', scrub(errorText(stateErr), tokens));
    }
    return { ok: false, error };
  }
}
