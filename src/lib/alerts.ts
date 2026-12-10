/**
 * Phone alerts for the studio through Pushover: paid orders, quote requests,
 * subscription sign-ups, gift purchases and contact messages. Each alert is sent
 * beside the studio's existing email, never instead of it.
 *
 * PUSHOVER_APP_TOKEN and PUSHOVER_USER_KEY (secrets) turn alerts on; with either
 * unset nothing is sent. Pushover is a third party: alerts carry first names,
 * references, plans, amounts and item counts only, never an email address, phone
 * number, street address, card detail or the body of a message.
 */
import type { Env } from '../types';

const PUSHOVER_URL = 'https://api.pushover.net/1/messages.json';
const TIMEOUT_MS = 5000;
/** Pushover's limits. */
const MAX_TITLE = 250;
const MAX_MESSAGE = 1024;

export interface StudioAlert {
  title: string;
  message: string;
  url?: string;
  urlTitle?: string;
}

/** True when Pushover accepted the alert. Never throws: a skip or failure is logged and false. */
export async function sendStudioAlert(
  env: Pick<Env, 'PUSHOVER_APP_TOKEN' | 'PUSHOVER_USER_KEY'>,
  alert: StudioAlert,
  fetchFn: typeof fetch = fetch
): Promise<boolean> {
  if (!env.PUSHOVER_APP_TOKEN || !env.PUSHOVER_USER_KEY) {
    console.warn('alerts.skipped', { reason: 'no Pushover secrets', title: alert.title });
    return false;
  }
  const body = new URLSearchParams({
    token: env.PUSHOVER_APP_TOKEN,
    user: env.PUSHOVER_USER_KEY,
    title: alert.title.slice(0, MAX_TITLE).trim(),
    message: alert.message.slice(0, MAX_MESSAGE).trim(),
  });
  if (alert.url) body.set('url', alert.url);
  if (alert.urlTitle) body.set('url_title', alert.urlTitle.slice(0, 100).trim());
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const res = await fetchFn(PUSHOVER_URL, { method: 'POST', body, signal: abort.signal });
    if (res.status === 200) return true;
    console.warn('alerts.failed', { status: res.status, title: alert.title });
    return false;
  } catch (err) {
    console.warn('alerts.failed', { status: 0, title: alert.title, error: err instanceof Error ? err.message : String(err) });
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The first word of a name typed by a customer, at most 40 characters; empty when it
 * holds an @ or a digit, so an email or phone typed into a name field never leaves.
 */
export function alertFirstName(raw: string | null | undefined): string {
  const first = String(raw ?? '').trim().split(/\s+/)[0] ?? '';
  if (/[@\d]/.test(first)) return '';
  return first.slice(0, 40);
}

/** The order's page in the Square dashboard. */
export function squareOrderUrl(orderId: string): string {
  return `https://app.squareup.com/dashboard/orders/overview/${encodeURIComponent(orderId)}`;
}
