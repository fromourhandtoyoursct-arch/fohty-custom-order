import { html } from 'hono/html';
import type { Env } from '../types';

const CALENDLY_PREFIX = 'https://calendly.com/';

/**
 * The free consultation's booking page, or undefined while CONSULTATION_URL is empty or
 * not an https://calendly.com/ address: the site then offers no booking it cannot take.
 */
export function consultationUrl(env: Pick<Env, 'CONSULTATION_URL'>): string | undefined {
  const url = env.CONSULTATION_URL;
  return url?.startsWith(CALENDLY_PREFIX) ? url : undefined;
}

/**
 * The approved line linking to /consultation from /catalog, /custom-order and /subscriptions,
 * in the page's existing text style `cls`; empty while consultationUrl gives no booking page.
 */
export function consultationLine(env: Pick<Env, 'CONSULTATION_URL'>, cls: string) {
  if (!consultationUrl(env)) return '';
  return html`<p class="${cls}">Not sure if press-ons are right for you? <a href="/consultation">Book a free 15 minute consultation.</a></p>`;
}
