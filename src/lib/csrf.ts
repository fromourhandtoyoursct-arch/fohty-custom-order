/**
 * CSRF middleware: double-submit cookie pattern.
 *
 * - Gives out a `__Host-csrf` cookie (NOT HttpOnly so client JS can read & include
 *   in headers) only with a page of ours that holds the token: a safe-method
 *   request answered with HTML that is not a 404. An icon, script, JSON or other
 *   404 answer sets none, so a request sent without the page's cookie (an email
 *   app's browser fetching /favicon.ico) cannot replace it (#58). A page that has
 *   the cookie keeps its value and renews its 12 hours.
 * - On state-changing methods (POST/PUT/PATCH/DELETE), requires the cookie value
 *   to match either `X-CSRF-Token` header or `_csrf` form field. A mismatch never
 *   runs the handler: a script's request (X-CSRF-Token header, or an Accept with no
 *   text/html) gets a JSON 403; a browser form throws `CsrfMismatch`, which
 *   src/index.ts answers with a page.
 * - Exempts: routes with `c.set('csrf_skip', true)` (e.g. webhook receiver,
 *   which authenticates via Square signature).
 *
 * Cookie attributes:
 *   - `__Host-` prefixed: forbids `domain=`, requires `Secure` + `Path=/`, so a
 *     compromised sibling subdomain cannot inject a cookie that satisfies the
 *     double-submit check. (`__Host-` does NOT require HttpOnly, so the cookie
 *     stays JS-readable for the header path.)
 *   - `Secure`, `SameSite=Lax`, `Path=/`, 12h max-age. Cloudflare terminates TLS
 *     at the edge, so every production request is HTTPS.
 */
import type { Context, Next } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { randomToken, timingSafeEqual } from './crypto';
import type { Env, HonoVars } from '../types';

type C = Context<{ Bindings: Env; Variables: HonoVars }>;

// Use `__Host-` prefix: forbids `domain=`, requires `secure` + `path=/`,
// so subdomain cookie injection cannot satisfy the form-token check.
const CSRF_COOKIE = '__Host-csrf';
const HEADER_NAME = 'x-csrf-token';
const FORM_FIELD = '_csrf';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Thrown for a browser form whose token does not match; src/index.ts answers it with a page. */
export class CsrfMismatch extends Error {
  constructor() {
    super('CSRF token missing or invalid');
    this.name = 'CsrfMismatch';
  }
}

function setCsrfCookie(c: C, token: string): void {
  setCookie(c, CSRF_COOKIE, token, {
    path: '/',
    sameSite: 'Lax',
    secure: true,
    maxAge: 60 * 60 * 12,
  });
}

/** A new token, set as the cookie and in context, for a page answering a mismatch with a form. */
export function issueCsrfCookie(c: C): string {
  const token = randomToken(24);
  setCsrfCookie(c, token);
  c.set('csrf_token', token);
  return token;
}

/** A script's request: it sends the token as a header, or does not ask for HTML. */
function isScriptRequest(c: C): boolean {
  return Boolean(c.req.header(HEADER_NAME)) || !(c.req.header('accept') ?? '').includes('text/html');
}

export async function csrf(c: C, next: Next): Promise<Response | void> {
  // Webhook endpoints authenticate via signature, not CSRF token.
  if (c.req.path.startsWith('/api/webhooks/') || c.get('csrf_skip')) {
    await next();
    return;
  }
  const cookieToken = getCookie(c, CSRF_COOKIE);
  const token = cookieToken || randomToken(24);
  c.set('csrf_token', token);

  if (SAFE_METHODS.has(c.req.method.toUpperCase())) {
    await next();
    const type = c.res.headers.get('content-type') ?? '';
    if (c.res.status !== 404 && type.startsWith('text/html')) setCsrfCookie(c, token);
    return;
  }

  let submitted = c.req.header(HEADER_NAME) ?? null;
  if (!submitted) {
    const ct = c.req.header('content-type') ?? '';
    if (ct.includes('application/x-www-form-urlencoded') || ct.includes('multipart/form-data')) {
      try {
        const form = await c.req.parseBody();
        const v = form[FORM_FIELD];
        if (typeof v === 'string') submitted = v;
      } catch {
        /* ignore */
      }
    }
  }
  if (!cookieToken || !submitted || !timingSafeEqual(submitted, cookieToken)) {
    if (isScriptRequest(c)) return c.json({ error: 'CSRF token missing or invalid' }, 403);
    throw new CsrfMismatch();
  }
  await next();
}

/** Convenience helper for views: read the CSRF token from context. */
export function csrfToken(c: C): string {
  return c.get('csrf_token') ?? '';
}
