// The page a browser form gets when its csrf token does not match (#58), in place of the raw
// JSON error: nothing was done, and a button goes back to the page the form came from.
import { html } from 'hono/html';
import type { Context } from 'hono';
import { Layout } from './layout';
import type { Env, HonoVars } from '../types';

type C = Context<{ Bindings: Env; Variables: HonoVars }>;

/** The Referer's path when it is a page of this site, else the homepage. */
function backPath(c: C): string {
  const referer = c.req.header('referer');
  if (!referer) return '/';
  try {
    const from = new URL(referer);
    return from.origin === new URL(c.req.url).origin ? `${from.pathname}${from.search}` : '/';
  } catch {
    return '/';
  }
}

export function csrfRetryPage(c: C): Response | Promise<Response> {
  return c.html(
    Layout({
      c,
      noindex: true,
      title: "Let's try that again",
      children: html`<section class="section"><div class="container narrow-col">
        <h1>Let's try that again</h1>
        <p>This page was open for a while, so we could not send your form. Nothing was sent or charged.</p>
        <p><a class="btn btn-primary" href="${backPath(c)}">Go back</a></p>
      </div></section>`,
    }),
    403
  );
}
