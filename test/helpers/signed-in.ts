// A bundled route app as index.ts mounts it, with authLoader's user_id and user_email already set,
// for route tests of pages behind requireAuth (/custom-order, /style-quiz) that are not about sign-in.
import { Hono } from 'hono';

type App = { request: (path: string, init: RequestInit, env: object, ctx: object) => Promise<Response> };

export function signedIn<T extends App>(app: T, userId = 1, email = 'ana@example.test'): T {
  const parent = new Hono<{ Variables: { user_id?: number; user_email?: string } }>();
  parent.use('*', async (c, next) => { c.set('user_id', userId); c.set('user_email', email); await next(); });
  parent.route('/', app as unknown as Hono);
  return parent as unknown as T;
}
