/**
 * Gift a Set / Gift a Subscription / gift order recipient emails.
 *
 * At payment (Square webhook) `sendGiftForOrder` stores the gift in
 * gift_card_activations. A gift whose chosen date is after today (Eastern time)
 * is stored as 'scheduled' with its deliver_on date and no recipient email goes
 * out; the daily cron's `sendDueGifts` sends it on that date. A gift with no
 * date, an unreadable date, today or a past date is sent at payment. A recipient
 * email that fails is stored as 'scheduled' again, so the next daily run retries it,
 * until two days after its date, when it ends 'failed' and the studio is told to send it by hand.
 * Once a recipient email is sent, the buyer gets their "has received your gift" note (src/lib/buyer-emails.ts).
 *
 * Gift a Set (#24): the site makes one Square digital gift card for the amount paid
 * (`ensureGiftCard`) at payment, and the recipient email carries its number. A card
 * Square refuses is tried again at delivery under the same retry rule; with no card,
 * no recipient email goes out and the studio is told.
 *
 * Gift order (#25): a shop bag marked "This is a gift" (order metadata fothy_gift "1"). Its
 * details are the copy frozen with the checkout attempt (src/lib/cart-gift.ts loadAttemptGift,
 * found through fothy_attempt_id), stored with gift_kind 'gift_order'. No gift card is made;
 * the recipient email names no set and no price, and a recipient on the suppression list gets none.
 */
import { STUDIO_EMAIL } from './admin';
import { sendStudioAlert, squareOrderUrl } from './alerts';
import { P_STYLE, SIGN_OFF_TEXT, buyerEmailHtml, logGiftDeliveredNoteFailure, sendGiftDeliveredNote } from './buyer-emails';
import { loadAttemptGift } from './cart-gift';
import { escapeHtml, sendEmail } from './email';
import { formatMoneyCents } from './money';
import { safeLog } from './redact';
import { squareFetch } from './square';
import { easternDate } from './version';
import type { Env } from '../types';

/** The recipient email check of the gift run; the bag's gift form (src/lib/cart-gift.ts) uses it too. */
export const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

type GiftKind = 'gift_set' | 'gift_subscription' | 'gift_order';

interface GiftRow {
  square_order_id: string;
  recipient_email: string;
  recipient_name: string;
  sender_name: string;
  gift_message: string;
  amount_cents: number;
  gift_kind: string | null;
  /** The Square gift card of a Gift a Set; gan is set only once the card is activated. */
  gift_card_id: string | null;
  gan: string | null;
}

interface SquareOrder {
  id?: string;
  metadata?: Record<string, string>;
  total_money?: { amount?: number };
  line_items?: Array<{ name?: string; base_price_money?: { amount?: number } }>;
  tenders?: Array<{ type?: string; payment_id?: string; card_details?: { card?: { fingerprint?: string } } }>;
}

interface SquareOrderMetadataPayload {
  order?: SquareOrder;
}

interface SquareGiftCard {
  id?: string;
  gan?: string;
  state?: string;
}

/**
 * What delivering a gift did; cardFailed when no gift card could be made, so no recipient email was tried;
 * 'suppressed' when a gift order's recipient is on the suppression list, so none is sent or retried.
 */
interface Delivery {
  outcome: 'sent' | 'retry' | 'failed' | 'suppressed';
  cardFailed?: true;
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
  let kind: GiftKind;
  let gift: { recipient_email: string; recipient_name: string; sender_name: string; gift_message: string; deliver_on: string | null };
  let amount: number;
  if (meta['fothy_kind'] === 'gift_set' || meta['fothy_kind'] === 'gift_subscription') {
    kind = meta['fothy_kind'];
    gift = {
      recipient_email: meta['gift_recipient_email'] ?? '', recipient_name: meta['gift_recipient_name'] ?? '',
      sender_name: meta['gift_sender_name'] ?? '', gift_message: meta['gift_message'] ?? '', deliver_on: meta['gift_deliver_on'] ?? '',
    };
    amount = order?.line_items?.[0]?.base_price_money?.amount ?? 0;
  } else if (meta['fothy_gift'] === '1') {
    // A shop bag marked as a gift: its details are the copy frozen with the checkout attempt.
    const frozen = meta['fothy_attempt_id'] ? await loadAttemptGift(env.DB, meta['fothy_attempt_id']) : null;
    if (!frozen) {
      safeLog('webhook.gift_email.skipped', { reason: 'no_gift_details', order_id: orderId });
      return;
    }
    kind = 'gift_order';
    gift = frozen;
    amount = order?.total_money?.amount ?? 0;
  } else {
    return;
  }

  const recipientEmail = gift.recipient_email.trim().toLowerCase();
  const recipientName = gift.recipient_name.slice(0, 120);
  const senderName = gift.sender_name.slice(0, 120);
  const giftMessage = gift.gift_message.slice(0, 500);
  const deliverOn = parseDeliverOn((gift.deliver_on ?? '').slice(0, 20));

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
    gift_card_id: null, gan: null,
  };
  // A dated Gift a Set gets its card now, so a card Square refuses is known before its date.
  const cardMissing = scheduled && kind === 'gift_set'
    && await ensureGiftCard(env, row, order).then(() => false, async (err: unknown) => {
      await sendCardFailedEmail(env, row, err, `No recipient email goes out until it is made: the daily gift run tries again on ${deliverOn}.`);
      return true;
    });
  const delivery = scheduled ? null : await deliverGift(env, row, easternDate(now), order);
  const recipientNote = delivery === null
    ? `Recipient email will be sent on ${escapeHtml(deliverOn ?? '')}.${cardMissing ? ' The gift card could not be made yet (see the separate email).' : ''}`
    : delivery.outcome === 'sent' ? 'Recipient email was just sent.'
    : delivery.cardFailed ? 'No recipient email went out: the gift card could not be made (see the separate email).'
    : delivery.outcome === 'suppressed' ? 'No recipient email went out: the recipient is on the suppression list.'
    : `Recipient email failed to send. ${retryNote(delivery.outcome)}`;

  await sendEmail(env, {
    to: STUDIO_EMAIL,
    subject: `Gift paid: ${kindLabel(kind)} for ${recipientName || recipientEmail}`,
    html: `<p>Square order <code>${escapeHtml(orderId)}</code> has been paid. ${recipientNote}</p>
           <p>From: ${escapeHtml(senderName)}<br>To: ${escapeHtml(recipientName)} &lt;${escapeHtml(recipientEmail)}&gt;<br>Amount: ${formatMoneyCents(amount)}${deliverOn ? `<br>Deliver on: ${escapeHtml(deliverOn)}` : ''}</p>`,
  }).catch(() => undefined);
  // A gift order is a shop order, which already has its "Paid order" phone alert (src/routes/webhooks-square.ts).
  if (kind === 'gift_order') return;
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
       RETURNING square_order_id, recipient_email, recipient_name, sender_name, gift_message, amount_cents, gift_kind, gift_card_id, gan`
  ).bind(today).all<GiftRow>();
  let sent = 0;
  for (const row of results ?? []) {
    const { outcome, cardFailed } = await deliverGift(env, row, today);
    if (outcome === 'sent') {
      sent++;
      continue;
    }
    if (cardFailed) continue; // deliverGift told the studio the card could not be made.
    if (outcome === 'suppressed') continue; // Not a failure: the recipient asked for no emails.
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
 * `today` as its date so the cron's `deliver_on <= today` selects it. A Gift a Set with no
 * gift card yet tries to make it first; with none made, no email is tried, the row takes the
 * same retry rule and the studio is told. A gift order makes no card; a recipient of one on the
 * suppression list gets nothing, and its row ends 'suppressed', so no run tries it again.
 */
async function deliverGift(env: Env, row: GiftRow, today: string, order?: SquareOrder): Promise<Delivery> {
  let mail: { subject: string; html: string; text?: string };
  if (row.gift_kind === 'gift_subscription') {
    mail = { subject: giftSubject(row), html: giftEmailHtml(row) };
  } else if (row.gift_kind === 'gift_order') {
    const suppressed = await env.DB.prepare(`SELECT 1 FROM suppression_list WHERE email = ? LIMIT 1`).bind(row.recipient_email).first();
    if (suppressed) {
      await env.DB.prepare(`UPDATE gift_card_activations SET status = 'suppressed' WHERE square_order_id = ?`).bind(row.square_order_id).run();
      safeLog('gift_email.skipped', { reason: 'suppressed', order_id: row.square_order_id });
      return { outcome: 'suppressed' };
    }
    mail = giftOrderEmail(row);
  } else {
    const gan = await ensureGiftCard(env, row, order).catch((err: unknown) => err instanceof Error ? err : new Error(String(err)));
    if (gan instanceof Error) {
      const outcome = await markForRetry(env, row, today);
      await sendCardFailedEmail(env, row, gan, retryNote(outcome));
      return { outcome, cardFailed: true };
    }
    mail = giftCardEmail(row, gan);
  }
  const result = await sendEmail(env, { to: row.recipient_email, ...mail })
    .catch((err): { ok: false; error: string } => ({ ok: false, error: err instanceof Error ? err.message : String(err) }));
  if (result.ok) {
    await env.DB.prepare(
      `UPDATE gift_card_activations SET status = 'active', activated_at = unixepoch() WHERE square_order_id = ?`
    ).bind(row.square_order_id).run().catch(() => undefined);
    // The buyer's "<Recipient> has received your gift", once per order; its failure never changes this outcome.
    await sendGiftDeliveredNote(env, row.square_order_id).catch((err) => logGiftDeliveredNoteFailure(row.square_order_id, err));
    return { outcome: 'sent' };
  }
  safeLog('gift_email.failed', { order_id: row.square_order_id, error: result.error ?? 'send_failed' });
  return { outcome: await markForRetry(env, row, today) };
}

/** The retry rule for a gift not delivered today: back to 'scheduled' until RETRY_DAYS after its date, then 'failed'. */
async function markForRetry(env: Env, row: GiftRow, today: string): Promise<'retry' | 'failed'> {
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

/**
 * The Gift a Set's Square gift card number: made once per order and stored on its row.
 * A row with a gan never calls Square. Otherwise: create the DIGITAL card (gift_card_id
 * stored at once, so a later try reads that card back instead of creating another),
 * ACTIVATE it for the amount paid unless Square already shows it ACTIVE, then store the
 * gan. Both calls carry per-order idempotency keys. A failure is stored on the row's
 * error and thrown. Logs carry the number's last 4 digits at most.
 */
async function ensureGiftCard(env: Env, row: GiftRow, order?: SquareOrder): Promise<string> {
  if (row.gan) return row.gan;
  const orderId = row.square_order_id;
  try {
    const o = order ?? (await squareFetch<SquareOrderMetadataPayload>(env, `/v2/orders/${encodeURIComponent(orderId)}`)).order;
    const tenders = o?.tenders ?? [];
    const instrument = tenders.find((t) => t.type === 'CARD' && t.card_details?.card?.fingerprint)?.card_details?.card?.fingerprint
      ?? tenders.find((t) => t.payment_id)?.payment_id;
    if (!instrument) throw new Error('the Square order has no card fingerprint or payment id');

    let card: SquareGiftCard | undefined;
    if (row.gift_card_id) {
      card = (await squareFetch<{ gift_card?: SquareGiftCard }>(env, `/v2/gift-cards/${encodeURIComponent(row.gift_card_id)}`)).gift_card;
    } else {
      card = (await squareFetch<{ gift_card?: SquareGiftCard }>(env, '/v2/gift-cards', {
        method: 'POST',
        body: { location_id: env.SQUARE_LOCATION_ID, gift_card: { type: 'DIGITAL' } },
        idempotencyKey: `fohty-gc-${orderId}`,
      })).gift_card;
      if (card?.id) {
        await env.DB.prepare(`UPDATE gift_card_activations SET gift_card_id = ? WHERE square_order_id = ?`).bind(card.id, orderId).run();
        row.gift_card_id = card.id;
      }
    }
    if (!card?.id || !card.gan) throw new Error('Square returned no gift card id or number');
    if (card.state !== 'ACTIVE') {
      await squareFetch(env, '/v2/gift-cards/activities', {
        method: 'POST',
        body: {
          gift_card_activity: {
            type: 'ACTIVATE',
            location_id: env.SQUARE_LOCATION_ID,
            gift_card_id: card.id,
            activate_activity_details: {
              amount_money: { amount: row.amount_cents, currency: 'USD' },
              reference_id: orderId,
              buyer_payment_instrument_ids: [instrument],
            },
          },
        },
        idempotencyKey: `fohty-gca-${orderId}`,
      });
    }
    await env.DB.prepare(`UPDATE gift_card_activations SET gift_card_id = ?, gan = ?, error = NULL WHERE square_order_id = ?`)
      .bind(card.id, card.gan, orderId).run();
    row.gan = card.gan;
    safeLog('gift_card.made', { order_id: orderId, gan_last4: card.gan.slice(-4) });
    return card.gan;
  } catch (err) {
    const error = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    await env.DB.prepare(`UPDATE gift_card_activations SET error = ? WHERE square_order_id = ?`).bind(error, orderId).run()
      .catch(() => undefined);
    safeLog('gift_card.failed', { order_id: orderId, error });
    throw new Error(error);
  }
}

/** The studio's word that a Gift a Set's gift card could not be made, so no recipient email went out. */
async function sendCardFailedEmail(env: Env, row: GiftRow, err: unknown, note: string): Promise<void> {
  const error = err instanceof Error ? err.message : String(err);
  await sendEmail(env, {
    to: STUDIO_EMAIL,
    subject: `Gift card could not be made: ${kindLabel(row.gift_kind)} for ${row.recipient_name || row.recipient_email}`,
    html: `<p>The Square gift card for Square order <code>${escapeHtml(row.square_order_id)}</code> (to ${escapeHtml(row.recipient_email)}) could not be made, so no recipient email went out. ${escapeHtml(note)}</p>
           <p>Error: ${escapeHtml(error)}</p>`,
  }).catch(() => undefined);
}

function retryNote(outcome: 'retry' | 'failed'): string {
  return outcome === 'retry'
    ? 'The daily gift run will try again tomorrow morning.'
    : 'It will not be tried again: please send the gift to the recipient by hand.';
}

function kindLabel(kind: string | null): string {
  return kind === 'gift_subscription' ? 'Subscription' : kind === 'gift_order' ? 'Order' : 'Set';
}

/** A name's first name: its first word as typed. */
export function firstWord(name: string): string {
  return name.trim().split(/\s+/)[0] ?? '';
}

/** The lines, the sign-off apart, as the site's email shell with no heading, and as text. */
function recipientMail(subject: string, lines: string[]): { subject: string; html: string; text: string } {
  return {
    subject,
    html: buyerEmailHtml('', lines.map((l) => `<p style="${P_STYLE}">${escapeHtml(l)}</p>`).join('\n        ')),
    text: [...lines, SIGN_OFF_TEXT].join('\n\n'),
  };
}

/**
 * The gift order recipient email, in the owner's approved words of 2026-12-24 (#25): the only variable
 * parts are the names and the message. It names no set, price or date, so the package stays a surprise.
 */
function giftOrderEmail(row: GiftRow): { subject: string; html: string; text: string } {
  return recipientMail(`${row.sender_name} sent you a gift from From Our Hand To Yours`, [
    `Hi ${firstWord(row.recipient_name)},`,
    `${row.sender_name} sent you a gift from From Our Hand To Yours.`,
    ...(row.gift_message.trim() ? [`${firstWord(row.sender_name)}'s message to you: "${row.gift_message}"`] : []),
  ]);
}

/**
 * The Gift a Set recipient email, in the owner's approved words of 2026-12-24 (#24): the only
 * variable parts are the names, the amount, the message and the gift card number. No other sentence.
 */
function giftCardEmail(row: GiftRow, gan: string): { subject: string; html: string; text: string } {
  const amount = formatMoneyCents(row.amount_cents).replace(/\.00$/, '');
  const lines = [
    `Hi ${firstWord(row.recipient_name)},`,
    `${row.sender_name} sent you a ${amount} From Our Hand To Yours gift card.`,
    ...(row.gift_message.trim() ? [`${firstWord(row.sender_name)}'s message to you: "${row.gift_message}"`] : []),
    `Your gift card number: ${gan}`,
  ];
  return recipientMail(`${row.sender_name} sent you a From Our Hand To Yours gift card`, lines);
}

function giftSubject(row: GiftRow): string {
  return `${row.sender_name ? `${row.sender_name} sent you a gift` : 'A gift just for you'} from From Our Hand To Yours`;
}

/** The Gift a Subscription recipient email (a Gift a Set gets giftCardEmail). */
function giftEmailHtml(row: GiftRow): string {
  const giftLabel = 'a subscription to From Our Hand To Yours';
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
