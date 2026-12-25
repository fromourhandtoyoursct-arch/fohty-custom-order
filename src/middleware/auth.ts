/**
 * Auth middleware.
 *
 * - `authLoader` runs early and populates c.var.user_id, c.var.user_email and
 *   c.var.square_customer_id if a valid session cookie is present.
 * - `requireAuth` guards routes that demand a logged-in user; redirects to /login
 *   with `?return_to=<path>` for HTML requests, or 401 JSON for API requests.
 * - `requireAuthFrom(page)` is requireAuth for a POST sent from a form on `page`:
 *   return_to names that page, since a GET of the POST's own path has no handler.
 */
import type { Context, Next } from 'hono';
import { loadSession } from '../lib/auth';
import type { Env, HonoVars } from '../types';

type C = Context<{ Bindings: Env; Variables: HonoVars }>;

export async function authLoader(c: C, next: Next): Promise<void> {
  const session = await loadSession(c.env, c);
  if (session) {
    c.set('user_id', session.userId);
    c.set('user_email', session.email);
    if (session.squareCustomerId) c.set('square_customer_id', session.squareCustomerId);
  }
  await next();
}

async function guard(c: C, next: Next, returnPath: string): Promise<Response | void> {
  if (c.get('user_id')) {
    await next();
    return;
  }
  const accept = c.req.header('accept') ?? '';
  if (accept.includes('application/json') && !accept.includes('text/html')) {
    return c.json({ error: 'auth_required' }, 401);
  }
  return c.redirect(`/login?return_to=${encodeURIComponent(returnPath)}`, 303);
}

export async function requireAuth(c: C, next: Next): Promise<Response | void> {
  const query = c.req.url.split('?')[1];
  return guard(c, next, c.req.path + (query ? `?${query}` : ''));
}

export function requireAuthFrom(page: string) {
  return (c: C, next: Next): Promise<Response | void> => guard(c, next, page);
}
