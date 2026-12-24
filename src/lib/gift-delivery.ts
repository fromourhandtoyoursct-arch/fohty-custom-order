/**
 * Gift a Set / Gift a Subscription recipient emails.
 *
 * At payment (Square webhook) `sendGiftForOrder` stores the gift in
 * gift_card_activations. A gift whose chosen date is after today (Eastern time)
 * is stored as 'scheduled' with its deliver_on date and no recipient email goes
 * out; the daily cron's `sendDueGifts` sends it on that date. A gift with no
 * date, an unreadable date, today or a past date is sent at payment. A recipient
 * email that fails is stored as 'scheduled' again, so the next daily run retries it,
 * until two days after its date, when it ends 'failed' and the studio is told to send it by hand.
 * Once a recipient email is sent, the buyer gets their "has received your gift" note (src/lib/buyer-emails.ts).
 */
import { STUDIO_EMAIL } from './admin';
import { sendStudioAlert, squareOrderUrl } from './alerts';
import { logGiftDeliveredNoteFailure, sendGiftDeliveredNote } from './buyer-emails';
import { escapeHtml, sendEmail } from './email';
import { formatMoneyCents } from './money';
import { safeLog } from './redact';
import { squareFetch } from './square';
import { easternDate } from './version';
import type { Env } from '../types';

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

type GiftKind = 'gift_set' | 'gift_subscription';

interface GiftRow {
  square_order_id: string;
  recipient_email: string;
  recipient_name: string;
  sender_name: string;
  gift_message: string;
  amount_cents: number;
  gift_kind: string | null;
}

interface SquareOrderMetadataPayload {
  order?: {
    id?: string;
    metadata?: Record<string, string>;
    line_items?: Array<{ name?: string; base_price_money?: { amount?: number } }>;
  };
}

/** The date as YYYY-MM-DD when it is a real calendar day, else null (treated as no date). */
export function parseDeliverOn(raw: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) return null;
  return m[0];
}

/** Called once payment clears: store the gift, then send it now or leave it for its date. */
export async function sendGiftForOrder(env: Env, orderId: string, now: Date): Promise<void> {
  // Read the order metadata first so we can validate this *is* a gift order before claiming.
  const resp = await squareFetch<SquareOrderMetadataPayload>(env, `/v2/orders/${encodeURIComponent(orderId)}`).catch(() => null);
  const order = resp?.order;
  const meta = order?.metadata ?? {};
  const kind = meta['fothy_kind'];
  if (kind !== 'gift_set' && kind !== 'gift_subscription') return;

  const recipientEmail = (meta['gift_recipient_email'] ?? '').trim().toLowerCase();
  const recipientName = (meta['gift_recipient_name'] ?? '').slice(0, 120);
  const senderName = (meta['gift_sender_name'] ?? '').slice(0, 120);
  const giftMessage = (meta['gift_message'] ?? '').slice(0, 500);
  const deliverOn = parseDeliverOn((meta['gift_deliver_on'] ?? '').slice(0, 20));
  const amount = order?.line_items?.[0]?.base_price_money?.amount ?? 0;

  if (!EMAIL_RE.test(recipientEmail)) {
    safeLog('webhook.gift_email.skipped', { reason: 'invalid_recipient', order_id: orderId });
    return;
  }

  const scheduled = deliverOn !== null && deliverOn > easternDate(now);
  // Atomic claim on the order id: re-uses gift_card_activations as the dedup ledger.
  const claim = await env.DB.prepare(
    `INSERT INTO gift_card_activations (square_order_id, square_payment_id, recipient_email, recipient_name, sender_name, gift_message, amount_cents, status, deliver_on, gift_kind)
       VALUES (?, '', ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(square_order_id) DO NOTHING
       RETURNING square_order_id`
  ).bind(orderId, recipientEmail, recipientName, senderName, giftMessage, amount, scheduled ? 'scheduled' : 'pending', deliverOn, kind)
    .first<{ square_order_id: string }>();
  if (!claim) return; // Already handled.

  const row: GiftRow = {
    square_order_id: orderId, recipient_email: recipientEmail, recipient_name: recipientName,
    sender_name: senderName, gift_message: giftMessage, amount_cents: amount, gift_kind: kind,
  };
  const outcome = scheduled ? null : await deliverGift(env, row, easternDate(now));
  const recipientNote = outcome === null
    ? `Recipient email will be sent on ${escapeHtml(deliverOn ?? '')}.`
    : outcome === 'sent' ? 'Recipient email was just sent.' : `Recipient email failed to send. ${retryNote(outcome)}`;

  await sendEmail(env, {
    to: STUDIO_EMAIL,
    subject: `Gift paid: ${kindLabel(kind)} for ${recipientName || recipientEmail}`,
    html: `<p>Square order <code>${escapeHtml(orderId)}</code> has been paid. ${recipientNote}</p>
           <p>From: ${escapeHtml(senderName)}<br>To: ${escapeHtml(recipientName)} &lt;${escapeHtml(recipientEmail)}&gt;<br>Amount: ${formatMoneyCents(amount)}${deliverOn ? `<br>Deliver on: ${escapeHtml(deliverOn)}` : ''}</p>`,
  }).catch(() => undefined);
  // Phone alert beside the studio email: the gift type and amount only, no names.
  await sendStudioAlert(env, {
    title: 'Gift bought',
    message: `Gift ${kindLabel(kind).toLowerCase()} paid: ${formatMoneyCents(amount)}.`,
    url: squareOrderUrl(orderId),
    urlTitle: 'Open in Square',
  });
}

/**
 * Daily cron: send each scheduled gift whose date is today or earlier (Eastern time).
 * One UPDATE claims the due rows (scheduled -> sending), so a retried or overlapping
 * run finds nothing left to send and no gift goes out twice. A gift whose email
 * fails goes back to 'scheduled' for the next day's run (or ends 'failed' once
 * RETRY_DAYS past its date), and the studio is told which.
 */
export async function sendDueGifts(env: Env, now: Date): Promise<{ due: number; sent: number }> {
  const today = easternDate(now);
  const { results } = await env.DB.prepare(
    `UPDATE gift_card_activations SET status = 'sending'
       WHERE status = 'scheduled' AND deliver_on <= ?
       RETURNING square_order_id, recipient_email, recipient_name, sender_name, gift_message, amount_cents, gift_kind`
  ).bind(today).all<GiftRow>();
  let sent = 0;
  for (const row of results ?? []) {
    const outcome = await deliverGift(env, row, today);
    if (outcome === 'sent') {
      sent++;
      continue;
    }
    await sendEmail(env, {
      to: STUDIO_EMAIL,
      subject: `Gift email failed: ${kindLabel(row.gift_kind)} for ${row.recipient_name || row.recipient_email}`,
      html: `<p>The recipient email for Square order <code>${escapeHtml(row.square_order_id)}</code> (to ${escapeHtml(row.recipient_email)}) failed to send on ${escapeHtml(today)}. ${retryNote(outcome)}</p>`,
    }).catch(() => undefined);
  }
  return { due: results?.length ?? 0, sent };
}

/** Days after its date that a failed gift email is still retried: tries on the date and the 2 runs after it. */
const RETRY_DAYS = 2;

/**
 * Send the recipient email and record the outcome on the row. On failure the row goes
 * back to 'scheduled' so the next daily cron run tries again ('retry'), until RETRY_DAYS
 * after its date, when it ends 'failed' and is not tried again. An undated gift gets
 * `today` as its date so the cron's `deliver_on <= today` selects it.
 */
async function deliverGift(env: Env, row: GiftRow, today: string): Promise<'sent' | 'retry' | 'failed'> {
  const result = await sendEmail(env, { to: row.recipient_email, subject: giftSubject(row), html: giftEmailHtml(row) })
    .catch((err): { ok: false; error: string } => ({ ok: false, error: err instanceof Error ? err.message : String(err) }));
  if (result.ok) {
    await env.DB.prepare(
      `UPDATE gift_card_activations SET status = 'active', activated_at = unixepoch() WHERE square_order_id = ?`
    ).bind(row.square_order_id).run().catch(() => undefined);
    // The buyer's "<Recipient> has received your gift", once per order; its failure never changes this outcome.
    await sendGiftDeliveredNote(env, row.square_order_id).catch((err) => logGiftDeliveredNoteFailure(row.square_order_id, err));
    return 'sent';
  }
  safeLog('gift_email.failed', { order_id: row.square_order_id, error: result.error ?? 'send_failed' });
  const after = await env.DB.prepare(
    `UPDATE gift_card_activations
       SET status = CASE WHEN date(COALESCE(deliver_on, ?), '+${RETRY_DAYS} days') <= ? THEN 'failed' ELSE 'scheduled' END,
           deliver_on = COALESCE(deliver_on, ?)
       WHERE square_order_id = ?
       RETURNING status`
  ).bind(today, today, today, row.square_order_id).first<{ status: string }>().catch(() => null);
  // A row the UPDATE did not reach stays out of 'scheduled', so no run tries it again.
  return after?.status === 'scheduled' ? 'retry' : 'failed';
}

function retryNote(outcome: 'retry' | 'failed'): string {
  return outcome === 'retry'
    ? 'The daily gift run will try again tomorrow morning.'
    : 'It will not be tried again: please send the gift to the recipient by hand.';
}

function kindLabel(kind: string | null): string {
  return kind === 'gift_subscription' ? 'Subscription' : 'Set';
}

function giftSubject(row: GiftRow): string {
  return `${row.sender_name ? `${row.sender_name} sent you a gift` : 'A gift just for you'} from From Our Hand To Yours`;
}

function giftEmailHtml(row: GiftRow): string {
  const giftLabel = row.gift_kind === 'gift_subscription' ? 'a subscription to From Our Hand To Yours' : 'a handcrafted nail set from From Our Hand To Yours';
  const { recipient_name: recipientName, sender_name: senderName, gift_message: giftMessage, amount_cents: amount } = row;
  return `<!DOCTYPE html><html><body style="font-family:Helvetica,Arial,sans-serif;color:#2c4a38;background:#F5F0E8;padding:40px;">
    <table style="max-width:560px;margin:0 auto;background:#fefdfb;border-radius:12px;padding:32px;border:1px solid #b8d4c4;">
      <tr><td>
        <h1 style="font-family:Georgia,serif;font-size:24px;margin:0 0 16px;color:#2c4a38;">A gift just for you</h1>
        ${recipientName ? `<p style="font-size:15px;">Hi ${escapeHtml(recipientName)},</p>` : ''}
        <p style="font-size:15px;line-height:1.55;">${senderName ? `<strong>${escapeHtml(senderName)}</strong> sent you` : "You've been sent"} ${escapeHtml(giftLabel)}${amount ? `, valued at ${formatMoneyCents(amount)}` : ''}.</p>
        ${giftMessage ? `<blockquote style="border-left:3px solid #96c8aa;padding:8px 14px;color:#5a7a68;font-style:italic;margin:18px 0;">${escapeHtml(giftMessage)}</blockquote>` : ''}
        <p style="font-size:15px;line-height:1.55;margin-top:18px;">Reply to this email with your shape, length, and color preferences, and our licensed nail technician will get to work. We'll send tracking once your set ships.</p>
        <hr style="border:none;border-top:1px solid #b8d4c4;margin:24px 0;">
        <p style="font-size:13px;color:#8aa898;font-style:italic;">With love,<br>From Our Hand To Yours</p>
      </td></tr>
    </table>
  </body></html>`;
}
