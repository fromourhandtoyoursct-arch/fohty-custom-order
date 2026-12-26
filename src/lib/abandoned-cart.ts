/**
 * Abandoned-cart capture + recovery.
 *
 * Lifecycle:
 *   1. User checks "Email me reminders" on the cart page; we POST /cart/email
 *      with email + consent.  Persist (cart_id, email, consent_at) to D1 `carts`.
 *   2. Cron sweep (hourly) finds rows with:
 *        - email IS NOT NULL
 *        - consent_at IS NOT NULL
 *        - email NOT IN suppression_list
 *        - updated_at < unixepoch()-3600 (1h idle)
 *        - abandoned_email_sent_at IS NULL
 *        - recovered_at IS NULL
 *        - checked_out_at IS NULL
 *      Send Resend reminder with /cart/recover/:token link; mark email_sent_at.
 *   3. Recovery: GET /cart/recover/:token sets `__Host-cart` cookie to the abandoned
 *      cart_id and 303 redirects to /cart; marks recovered_at.
 *
 * Unpaid gifts (sweepUnpaidGifts, same hourly cron and delay): the buyer of a gift still
 * 'link_created' gets one reminder with the Square pay link and the same unsubscribe link.
 */
import { randomToken, sha256Base64Url } from './crypto';
import { escapeAttr, escapeHtml, sendEmail } from './email';
import { hydrateCartForDisplay, loadCart } from './cart';
import { formatMoneyCents } from './money';
import type { Env } from '../types';

const ABANDON_AFTER_SEC = 3600;          // 1h idle
const RECOVERY_TOKEN_TTL_SEC = 7 * 86400; // 7 days: the bag link
const UNSUBSCRIBE_TOKEN_TTL_SEC = 30 * 86400; // 30 days: the unsubscribe link, and the token's KV life
const KV_MIN_TTL_SEC = 60; // Workers KV refuses an expiration under 60 seconds away

/** Capture email + consent for the current cart. */
export async function captureCartEmail(env: Env, cartId: string, email: string, consent: boolean): Promise<void> {
  const e = email.toLowerCase().trim();
  if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(e)) return;

  // Mirror cart minimal data into D1 so the cron can find it without touching KV.
  const cart = await loadCart(env, cartId);
  const subtotal = await computeSubtotalCents(env, cart);

  await env.DB.prepare(
    `INSERT INTO carts (id, email, consent_at, items_json, subtotal_cents, updated_at)
       VALUES (?, ?, CASE WHEN ? = 1 THEN unixepoch() ELSE NULL END, ?, ?, unixepoch())
       ON CONFLICT(id) DO UPDATE SET
         email = excluded.email,
         consent_at = CASE WHEN ? = 1 THEN unixepoch() ELSE carts.consent_at END,
         items_json = excluded.items_json,
         subtotal_cents = excluded.subtotal_cents,
         updated_at = unixepoch()`
  ).bind(cartId, e, consent ? 1 : 0, JSON.stringify(cart.items), subtotal, consent ? 1 : 0).run();
}

async function computeSubtotalCents(env: Env, cart: Awaited<ReturnType<typeof loadCart>>): Promise<number> {
  if (cart.items.length === 0) return 0;
  const hydrated = await hydrateCartForDisplay(env, cart).catch(() => null);
  return hydrated?.subtotal_cents ?? 0;
}

interface AbandonedRow {
  id: string;
  email: string;
  subtotal_cents: number;
  items_json: string;
}

/** Cron: run hourly. Sends one reminder per qualifying cart. */
export async function sweepAbandonedCarts(env: Env): Promise<{ scanned: number; sent: number; suppressed: number }> {
  const now = Math.floor(Date.now() / 1000);
  const threshold = now - ABANDON_AFTER_SEC;
  const rows = await env.DB.prepare(
    `SELECT c.id, c.email, c.subtotal_cents, c.items_json
       FROM carts c
       WHERE c.email IS NOT NULL
         AND c.consent_at IS NOT NULL
         AND c.updated_at < ?
         AND c.abandoned_email_sent_at IS NULL
         AND c.recovered_at IS NULL
         AND c.checked_out_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM suppression_list s WHERE s.email = c.email)
       ORDER BY c.updated_at ASC
       LIMIT 50`
  ).bind(threshold).all<AbandonedRow>();
  const list = rows.results ?? [];
  let sent = 0;
  for (const cart of list) {
    // Mark sent FIRST to prevent duplicate sends on cron overlap.
    const claim = await env.DB.prepare(
      `UPDATE carts SET abandoned_email_sent_at = unixepoch()
         WHERE id = ? AND abandoned_email_sent_at IS NULL
         RETURNING id`
    ).bind(cart.id).first();
    if (!claim) continue;

    const token = await issueRecoveryToken(env, { cart_id: cart.id });
    const recoveryUrl = `${env.SITE_ORIGIN}/cart/recover/${token}`;
    const subj = 'Did you forget something?';
    const total = formatMoneyCents(cart.subtotal_cents);
    const html = `<!DOCTYPE html><html><body style="font-family:Helvetica,Arial,sans-serif;color:#2c4a38;background:#F5F0E8;padding:40px;">
      <table style="max-width:520px;margin:0 auto;background:#fefdfb;border-radius:12px;padding:32px;border:1px solid #b8d4c4;">
        <tr><td>
          <h1 style="font-family:Georgia,serif;font-size:24px;margin:0 0 16px;color:#2c4a38;">You left something behind</h1>
          <p style="font-size:15px;line-height:1.55;">We saved your cart so you can finish whenever you're ready.</p>
          <p style="font-size:15px;"><strong>Subtotal:</strong> ${total}</p>
          <p style="text-align:center;margin:28px 0;">
            <a href="${recoveryUrl}" style="display:inline-block;background:#96c8aa;color:#fefdfb;padding:14px 28px;border-radius:6px;text-decoration:none;font-weight:500;">Return to my cart</a>
          </p>
          <p style="font-size:12px;color:#8aa898;margin-top:32px;">Don't want these emails? <a href="${env.SITE_ORIGIN}/unsubscribe/${token}" style="color:#96c8aa;">Unsubscribe</a>.</p>
        </td></tr>
      </table>
    </body></html>`;
    const text = `You left something in your cart. Subtotal: ${total}. Return: ${recoveryUrl}`;
    await sendEmail(env, { to: cart.email, subject: subj, html, text });
    sent += 1;
  }
  return { scanned: list.length, sent, suppressed: 0 };
}

interface UnpaidGiftRow {
  id: string;
  sender_email: string;
  recipient_name: string;
  amount_cents: number;
  payment_link_url: string;
}

export const GIFT_REMINDER_SUBJECT = 'You left your gift in the bag';

/** The one reminder to the buyer of a gift left unpaid (never to the recipient). */
export function giftReminderEmail(gift: UnpaidGiftRow, unsubscribeUrl: string): { subject: string; html: string; text: string } {
  const firstName = gift.recipient_name.trim().split(/\s+/)[0] ?? '';
  const amount = formatMoneyCents(gift.amount_cents);
  const html = `<!DOCTYPE html><html><body style="font-family:Helvetica,Arial,sans-serif;color:#2c4a38;background:#F5F0E8;padding:40px;">
      <table style="max-width:520px;margin:0 auto;background:#fefdfb;border-radius:12px;padding:32px;border:1px solid #b8d4c4;">
        <tr><td>
          <h1 style="font-family:Georgia,serif;font-size:24px;margin:0 0 16px;color:#2c4a38;">${GIFT_REMINDER_SUBJECT}</h1>
          <p style="font-size:15px;line-height:1.55;">Your gift for ${escapeHtml(firstName)} is still waiting. Finish whenever you're ready and we'll take it from there.</p>
          <p style="font-size:15px;"><strong>Gift amount:</strong> ${amount}</p>
          <p style="text-align:center;margin:28px 0;">
            <a href="${escapeAttr(gift.payment_link_url)}" style="display:inline-block;background:#96c8aa;color:#fefdfb;padding:14px 28px;border-radius:6px;text-decoration:none;font-weight:500;">Finish my gift</a>
          </p>
          <p style="font-size:15px;line-height:1.55;">With love, From Our Hand To Yours</p>
          <p style="font-size:12px;color:#8aa898;margin-top:32px;">Don't want these emails? <a href="${escapeAttr(unsubscribeUrl)}" style="color:#96c8aa;">Unsubscribe</a>.</p>
        </td></tr>
      </table>
    </body></html>`;
  const text = `Your gift for ${firstName} is still waiting. Gift amount: ${amount}. Finish it here: ${gift.payment_link_url}\n\nWith love, From Our Hand To Yours\n\nUnsubscribe: ${unsubscribeUrl}`;
  return { subject: GIFT_REMINDER_SUBJECT, html, text };
}

/**
 * Cron: run hourly with the cart sweep, same delay. Sends the buyer one reminder for each
 * gift still 'link_created' (src/lib/gift-purchases.ts) ABANDON_AFTER_SEC after it started.
 */
export async function sweepUnpaidGifts(env: Env, now: Date): Promise<{ scanned: number; sent: number; failed: number }> {
  const threshold = Math.floor(now.getTime() / 1000) - ABANDON_AFTER_SEC;
  const rows = await env.DB.prepare(
    `SELECT g.id, g.sender_email, g.recipient_name, g.amount_cents, g.payment_link_url
       FROM gift_purchases g
       WHERE g.status = 'link_created'
         AND g.reminder_sent_at IS NULL
         AND g.created_at < ?
         AND NOT EXISTS (SELECT 1 FROM suppression_list s WHERE s.email = lower(g.sender_email))
       ORDER BY g.created_at ASC
       LIMIT 50`
  ).bind(threshold).all<UnpaidGiftRow>();
  const list = rows.results ?? [];
  let sent = 0;
  let failed = 0;
  for (const gift of list) {
    // Claim FIRST, as the cart sweep does; the status check skips a gift the webhook paid since the SELECT.
    const claim = await env.DB.prepare(
      `UPDATE gift_purchases SET reminder_sent_at = unixepoch()
         WHERE id = ? AND status = 'link_created' AND reminder_sent_at IS NULL
         RETURNING id`
    ).bind(gift.id).first();
    if (!claim) continue;

    const token = await issueRecoveryToken(env, { gift_id: gift.id });
    const mail = giftReminderEmail(gift, `${env.SITE_ORIGIN}/unsubscribe/${token}`);
    const res = await sendEmail(env, { to: gift.sender_email, ...mail });
    if (res.ok) sent += 1;
    else failed += 1;
  }
  return { scanned: list.length, sent, failed };
}

/**
 * Recovery token: random nonce, hashed and stored in KV cache with the cart_id (cart
 * reminder) or gift_id (gift reminder, unsubscribe only). The token lives in KV until
 * expires_at, 30 days. Cart recovery uses it once within 7 days of issued_at
 * (consumeRecoveryToken marks it used_at and keeps it until expires_at, as the reminder's
 * unsubscribe link shares it); the unsubscribe link changes nothing on it, so it works again
 * until the token ends. A token issued before expires_at existed ends 7 days after issued_at.
 */
async function issueRecoveryToken(env: Env, ref: { cart_id: string } | { gift_id: string }): Promise<string> {
  const token = randomToken(24);
  const tokenHash = await sha256Base64Url(token);
  const issuedAt = Date.now();
  const expiresAt = Math.floor(issuedAt / 1000) + UNSUBSCRIBE_TOKEN_TTL_SEC;
  await env.CACHE.put(`recover:${tokenHash}`, JSON.stringify({ ...ref, issued_at: issuedAt, expires_at: expiresAt }), {
    expiration: expiresAt,
  });
  return token;
}

export async function consumeRecoveryToken(env: Env, token: string): Promise<{ cartId: string } | null> {
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) return null;
  const tokenHash = await sha256Base64Url(token);
  const raw = await env.CACHE.get(`recover:${tokenHash}`, { type: 'json' });
  if (!raw) return null;
  const data = raw as { cart_id?: string; issued_at?: number; expires_at?: number; used_at?: number };
  if (typeof data.cart_id !== 'string' || typeof data.issued_at !== 'number' || data.used_at !== undefined) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  const issuedSec = Math.floor(data.issued_at / 1000);
  if (nowSec >= issuedSec + RECOVERY_TOKEN_TTL_SEC) return null;
  // Mark used in place of deleting it, so the same email's Unsubscribe link still works.
  const expiresAt = typeof data.expires_at === 'number' ? data.expires_at : issuedSec + RECOVERY_TOKEN_TTL_SEC;
  await env.CACHE.put(`recover:${tokenHash}`, JSON.stringify({ ...data, used_at: Date.now() }), {
    expiration: Math.max(expiresAt, nowSec + KV_MIN_TTL_SEC),
  });
  await env.DB.prepare(`UPDATE carts SET recovered_at = unixepoch() WHERE id = ?`).bind(data.cart_id).run().catch(() => undefined);
  return { cartId: data.cart_id };
}

/** Add the cart's or gift buyer's email to the suppression list; the token stays in KV (a repeat changes nothing). */
export async function consumeUnsubscribeToken(env: Env, token: string): Promise<{ email: string } | null> {
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) return null;
  const tokenHash = await sha256Base64Url(token);
  const raw = await env.CACHE.get(`recover:${tokenHash}`, { type: 'json' });
  if (!raw) return null;
  const data = raw as { cart_id?: string; gift_id?: string };
  let email: string | null | undefined;
  if (typeof data.cart_id === 'string') {
    email = (await env.DB.prepare(`SELECT email FROM carts WHERE id = ?`).bind(data.cart_id).first<{ email: string | null }>())?.email;
  } else if (typeof data.gift_id === 'string') {
    // Gift reminder (sweepUnpaidGifts): the buyer's email as typed, lowercased like the cart's.
    email = (await env.DB.prepare(`SELECT lower(sender_email) AS email FROM gift_purchases WHERE id = ?`).bind(data.gift_id).first<{ email: string }>())?.email;
  }
  if (!email) return null;
  await env.DB.prepare(
    `INSERT INTO suppression_list (email, reason) VALUES (?, 'unsubscribe')
       ON CONFLICT(email) DO NOTHING`
  ).bind(email).run();
  return { email };
}
