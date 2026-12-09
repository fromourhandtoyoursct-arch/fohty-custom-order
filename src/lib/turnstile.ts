/**
 * Cloudflare Turnstile bot check for the public forms (custom order, contact).
 *
 * TURNSTILE_SITE_KEY (var) turns the widget on; TURNSTILE_SECRET (secret) turns the
 * server-side Siteverify check on. With neither set the forms work without a check,
 * so local and preview builds do not break.
 */
import { html } from 'hono/html';
import type { Env } from '../types';

export const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';
const SITEVERIFY_URL = `${TURNSTILE_ORIGIN}/turnstile/v0/siteverify`;

/** The widget markup, or nothing when no site key is set. The widget adds the
 * hidden `cf-turnstile-response` field to the enclosing form; /js/turnstile-guard.js
 * stops a submit with no token and shows the form's `[data-turnstile-error]`. */
export function turnstileWidget(siteKey: string | undefined) {
  if (!siteKey) return '';
  return html`<div class="cf-turnstile" data-sitekey="${siteKey}" data-theme="light"></div>
    <script src="${TURNSTILE_ORIGIN}/turnstile/v0/api.js" async defer></script>
    <script src="/js/turnstile-guard.js" defer></script>`;
}

/**
 * True when the submission may go on: no secret set, or Siteverify accepts the token.
 * A missing token, a refused token, or Siteverify being unreachable is false.
 */
export async function verifyTurnstile(
  env: Pick<Env, 'TURNSTILE_SECRET'>,
  token: string,
  ip: string,
  fetchFn: typeof fetch = fetch
): Promise<boolean> {
  if (!env.TURNSTILE_SECRET) return true;
  if (!token) return false;
  const body = new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token });
  if (ip && ip !== 'unknown') body.set('remoteip', ip);
  try {
    const res = await fetchFn(SITEVERIFY_URL, { method: 'POST', body });
    const data = (await res.json()) as { success?: unknown; 'error-codes'?: unknown };
    if (data.success === true) return true;
    console.warn('turnstile.refused', { codes: data['error-codes'] });
    return false;
  } catch (err) {
    console.warn('turnstile.siteverify.failed', err instanceof Error ? err.message : String(err));
    return false;
  }
}
