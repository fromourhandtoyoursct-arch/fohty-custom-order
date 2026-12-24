import { Hono } from 'hono';
import { setCookie } from 'hono/cookie';
import { sha256Hex, timingSafeEqual } from '../lib/crypto';
import { UNLOCK_COOKIE, newUnlockToken, unlockTokenKey } from '../middleware/site-lock';
import type { Env, HonoVars } from '../types';

const unlock = new Hono<{ Bindings: Env; Variables: HonoVars }>();

const THIRTY_DAYS_SEC = 60 * 60 * 24 * 30;

/**
 * GET /unlock?key=<secret>: the owner's private link past the lockdown notice
 * (src/middleware/site-lock.ts). The secret is the CACHE KV value `site:unlock_key`,
 * never in code. Both sides are hashed first so the constant-time compare sees
 * equal lengths. With no key in KV every attempt is refused.
 */
unlock.get('/unlock', async (c) => {
  const given = c.req.query('key') ?? '';
  const secret = await c.env.CACHE.get('site:unlock_key');
  if (!secret || !given || !timingSafeEqual(await sha256Hex(given), await sha256Hex(secret))) {
    return c.text('Forbidden', 403);
  }
  const token = newUnlockToken();
  await c.env.CACHE.put(unlockTokenKey(token), '1', { expirationTtl: THIRTY_DAYS_SEC });
  setCookie(c, UNLOCK_COOKIE, token, {
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    maxAge: THIRTY_DAYS_SEC,
  });
  c.header('Cache-Control', 'no-store');
  return c.redirect('/', 302);
});

export default unlock;
