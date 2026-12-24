/**
 * Lockdown switch (issue #22): closes the whole storefront behind a brand notice.
 *
 * The switch is the CACHE KV key `site:locked` (`1` = closed; missing or anything
 * else = open), so the owner flips it with `wrangler kv key put|delete` and no
 * deploy. The value is cached in memory for 30 seconds per KV binding.
 *
 * The owner sees the real site through /unlock (src/routes/unlock.ts), which sets
 * the `fothy_unlock` cookie; its token is valid while `site:unlock:<token>` is in KV.
 * Cron jobs (scheduled()) never pass through here, so they keep running.
 */
import type { Context, Next } from 'hono';
import { getCookie } from 'hono/cookie';
import { randomToken } from '../lib/crypto';
import { LockedPage } from '../views/locked';
import type { Env, HonoVars } from '../types';

export const LOCK_KEY = 'site:locked';
export const UNLOCK_COOKIE = 'fothy_unlock';
/** KV key that marks a bypass token as valid; written with a 30-day TTL by /unlock. */
export const unlockTokenKey = (token: string) => `site:unlock:${token}`;
/** A bypass token: 32 random bytes, which is 43 base64url characters. */
export const newUnlockToken = () => randomToken(32);
/** A cookie of any other shape is never a token /unlock issued, and a long one would exceed KV's 512-byte key limit. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

const CACHE_MS = 30_000;
const cache = new WeakMap<KVNamespace, { locked: boolean; at: number }>();

export async function isSiteLocked(kv: KVNamespace, now = Date.now()): Promise<boolean> {
  const hit = cache.get(kv);
  if (hit && now - hit.at < CACHE_MS) return hit.locked;
  const locked = (await kv.get(LOCK_KEY)) === '1';
  cache.set(kv, { locked, at: now });
  return locked;
}

/** Paths that answer while locked: health, Square webhooks, the unlock link, and the notice's own CSS and logo. */
function isExempt(path: string): boolean {
  return path === '/health' || path.startsWith('/health/')
    || path.startsWith('/webhooks/') || path.startsWith('/api/webhooks/')
    || path === '/unlock'
    || path === '/global.css' || path.startsWith('/assets/');
}

type C = Context<{ Bindings: Env; Variables: HonoVars }>;

export async function siteLock(c: C, next: Next): Promise<Response | void> {
  if (isExempt(c.req.path) || !(await isSiteLocked(c.env.CACHE))) {
    await next();
    return;
  }
  const token = getCookie(c, UNLOCK_COOKIE);
  if (token && TOKEN_SHAPE.test(token) && (await c.env.CACHE.get(unlockTokenKey(token))) !== null) {
    await next();
    return;
  }
  return c.html(LockedPage(c.env.CF_VERSION_METADATA), 503, {
    'Cache-Control': 'no-store',
    'Retry-After': '3600',
  });
}
