/**
 * The buyer's "Thank you for your purchase" email, sent once per paid Square order
 * from the payment webhook (src/routes/webhooks-square.ts), with what happens next:
 *   - Gift a Set / Gift a Subscription (order metadata fothy_kind gift_set / gift_subscription):
 *     that the recipient's gift card email is coming (or its scheduled date), the gift and amount.
 *   - Set order (a shop cart checkout in checkout_attempts): the set names and the shipping
 *     timing for the chosen method (src/lib/shipping-timing.ts): the ready timing when every set
 *     is switched to Ready to ship in ready_sets, one of each, else the made-to-order timing.
 *   - Custom order (order metadata fothy_kind custom_order, set on the pay link the studio makes
 *     on /admin/orders, src/lib/custom-orders.ts): a confirmed one gets #26's approved paid wording
 *     with its ship-by date; one paid through the older hand-made link, the 3 to 5 business days line.
 * Quiz plans have their own confirmation (src/lib/style-quiz-orders.ts); other orders get none.
 * The order id is claimed in buyer_emails (migrations/0008_buyer_emails.sql) before sending,
 * so repeated payment events send nothing more. Transactional: no marketing footer.
 * For gifts, and set orders marked as a gift (#25), sendGiftDeliveredNote tells the same buyer once the
 * recipient's gift email is sent.
 */
import { alertFirstName } from './alerts';
import { escapeAttr, escapeHtml, sendEmail } from './email';
import { firstWord, parseDeliverOn } from './gift-delivery';
import { formatMoneyCents } from './money';
import { readySetIds } from './ready-sets';
import { safeLog } from './redact';
import { bagAllReady, shippingTiming } from './shipping-timing';
import { squareFetch, SquareApiError } from './square';
import { QUIZ_CART_PREFIX } from './style-quiz-orders';
import { easternDate } from './version';
import type { PaidCustomOrder } from './custom-orders';
import type { Env } from '../types';

const THANK_YOU_SUBJECT = 'Thank you for your purchase';

type BuyerEmailKind = 'gift' | 'set' | 'custom';

/** The fields of Square's Payment object this email reads. */
export interface PaidPayment {
  order_id: string;
  buyer_email_address?: string;
  receipt_url?: string;
}

interface SquareOrderPayload {
  order?: {
    metadata?: Record<string, string>;
    total_money?: { amount?: number; currency?: string };
    line_items?: Array<{ name?: string; catalog_object_id?: string; quantity?: string; metadata?: Record<string, string>; base_price_money?: { amount?: number } }>;
    fulfillments?: Array<{ shipment_details?: { recipient?: { display_name?: string } } }>;
  };
}

interface ThankYouContent {
  kind: BuyerEmailKind;
  orderId: string;
  buyerFirstName: string;
  recipientFirstName: string;
  /** Gift a Set or Gift a Subscription. */
  giftLabel: string;
  /** YYYY-MM-DD when the gift's recipient email waits for a later date, else null. */
  scheduledOn: string | null;
  setNames: string[];
  shippingMethod: 'standard' | 'rush';
  /** Every set in the order is Ready to ship (bagAllReady). */
  allReady: boolean;
  amountCents: number | null;
  currency: string;
  receiptUrl: string;
}

/**
 * Send the buyer's thank-you once for this paid order; a buyer with no email is logged and skipped.
 * `custom` is the confirmed custom order this payment is for (src/lib/custom-orders.ts
 * markCustomOrderPaid), whose thank-you is #26's approved wording with its ship-by date.
 */
export async function sendBuyerThankYou(env: Env, payment: PaidPayment, now: Date, custom: PaidCustomOrder | null): Promise<void> {
  const orderId = payment.order_id;
  // Only Square's 404 means there is no such order; any other failure throws, so the
  // webhook fails and Square's retry sends the thank-you.
  const order = (await squareFetch<SquareOrderPayload>(env, `/v2/orders/${encodeURIComponent(orderId)}`).catch((err: unknown) => {
    if (err instanceof SquareApiError && err.status === 404) return null;
    throw err;
  }))?.order;
  if (!order) {
    safeLog('buyer_email.skipped', { reason: 'order_not_found', order_id: orderId });
    return;
  }
  const meta = order.metadata ?? {};
  const checkout = await env.DB.prepare(
    `SELECT a.cart_id, c.email FROM checkout_attempts a LEFT JOIN carts c ON c.id = a.cart_id
       WHERE a.square_order_id = ? LIMIT 1`
  ).bind(orderId).first<{ cart_id: string; email: string | null }>();

  let kind: BuyerEmailKind;
  if (meta['fothy_kind'] === 'gift_set' || meta['fothy_kind'] === 'gift_subscription') kind = 'gift';
  else if (meta['fothy_kind'] === 'custom_order') kind = 'custom';
  else if (checkout && !checkout.cart_id.startsWith(QUIZ_CART_PREFIX)) kind = 'set';
  else return;

  // The payment's email, then the gift form's sender email (#21), then the shop cart's.
  const confirmed = kind === 'custom' ? custom : null;
  const to = (payment.buyer_email_address ?? '').trim() || (meta['gift_sender_email'] ?? '').trim()
    || (kind === 'set' ? (checkout?.email ?? '').trim() : '') || (confirmed?.email ?? '').trim();
  if (!to) {
    safeLog('buyer_email.skipped', { reason: 'no_buyer_email', order_id: orderId, kind });
    return;
  }
  const suppressed = await env.DB.prepare(`SELECT 1 FROM suppression_list WHERE email = ? LIMIT 1`).bind(to.toLowerCase()).first();
  if (suppressed) {
    safeLog('buyer_email.skipped', { reason: 'suppressed', order_id: orderId, kind });
    return;
  }

  const deliverOn = kind === 'gift' ? parseDeliverOn((meta['gift_deliver_on'] ?? '').slice(0, 20)) : null;
  // Catalog lines are the sets; the shipping line has no catalog object. Each carries its item id
  // from createCheckoutLink (src/lib/checkout.ts); a line without one is made to order.
  const setLines = (order.line_items ?? []).filter((l) => l.catalog_object_id);
  const allReady = kind === 'set' && bagAllReady(
    setLines.map((l) => ({ item_id: l.metadata?.['fothy_item_id'] ?? '', qty: Number(l.quantity) })),
    await readySetIds(env.DB),
  );
  const content: ThankYouContent = {
    kind,
    orderId,
    buyerFirstName: alertFirstName(kind === 'gift'
      ? meta['gift_sender_name']
      : order.fulfillments?.find((f) => f.shipment_details?.recipient?.display_name)?.shipment_details?.recipient?.display_name),
    recipientFirstName: kind === 'gift' ? alertFirstName(meta['gift_recipient_name']) : '',
    giftLabel: meta['fothy_kind'] === 'gift_subscription' ? 'Gift a Subscription' : 'Gift a Set',
    scheduledOn: deliverOn !== null && deliverOn > easternDate(now) ? deliverOn : null,
    setNames: setLines.filter((l) => l.name).map((l) => l.name as string),
    shippingMethod: meta['fothy_shipping_method'] === 'rush' ? 'rush' : 'standard',
    allReady,
    amountCents: typeof order.total_money?.amount === 'number' ? order.total_money.amount : null,
    currency: order.total_money?.currency ?? 'USD',
    receiptUrl: payment.receipt_url ?? '',
  };

  const claim = await env.DB.prepare(
    `INSERT INTO buyer_emails (order_id, kind, buyer_email, buyer_first_name, recipient_first_name)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(order_id) DO NOTHING
       RETURNING order_id`
  ).bind(orderId, kind, to, content.buyerFirstName, content.recipientFirstName).first<{ order_id: string }>();
  if (!claim) return; // Already sent for this order.

  const result = await sendEmail(env, { to, ...(confirmed ? paidCustomEmail(confirmed) : thankYouEmail(content)) });
  if (!result.ok) {
    // Release the claim and fail the webhook, so Square's retry sends it.
    await env.DB.prepare(`DELETE FROM buyer_emails WHERE order_id = ?`).bind(orderId).run();
    throw new Error(`buyer thank-you email failed: ${result.error ?? 'send_failed'}`);
  }
  // A thank-you sent on Square's retry, after a failed one: the gift may have gone out
  // meanwhile, when there was no buyer to tell, and nothing delivers it again. Tell them now.
  // A shop order marked as a gift (#25, gift_kind gift_order) is kind 'set' here.
  if (kind === 'gift' || kind === 'set') {
    const delivered = await env.DB.prepare(`SELECT 1 FROM gift_card_activations WHERE square_order_id = ? AND status = 'active'`).bind(orderId).first();
    if (delivered) await sendGiftDeliveredNote(env, orderId).catch((err) => logGiftDeliveredNoteFailure(orderId, err));
  }
}

/** "Hello Jordan, thank you for your purchase." or, with no name, "Hello, thank you for your purchase." */
function greetingLine(firstName: string): string {
  return `Hello${firstName ? ` ${firstName}` : ''}, thank you for your purchase.`;
}

/** What happens next, by purchase kind: every line promises only what the site does. */
function expectationLines(c: ThankYouContent): string[] {
  if (c.kind === 'gift') {
    const recipient = c.recipientFirstName || 'your recipient';
    if (c.scheduledOn) {
      return [`We are working on fulfilling your order. The gift card email for ${recipient} is scheduled to go out on ${longDate(c.scheduledOn)}, and we will let you know once ${recipient} receives it.`];
    }
    return [`We are working on fulfilling your order and will let you know once ${recipient} receives their gift card email.`];
  }
  if (c.kind === 'custom') {
    return ['Your custom set ships within 3 to 5 business days after your order is confirmed. We will email you the tracking number once it ships.'];
  }
  return [`${shippingTiming(c.allReady)[c.shippingMethod]} We will email you the tracking number once it ships.`];
}

/** What they bought: the gift and its amount, or the set names; with the amount paid. */
function purchaseLine(c: ThankYouContent): string {
  const amount = c.amountCents === null ? '' : formatMoneyCents(c.amountCents, c.currency);
  if (c.kind === 'gift') return `${c.giftLabel}${amount ? `, ${amount}` : ''}`;
  const what = c.kind === 'custom' ? 'Your custom set' : c.setNames.length ? c.setNames.join(', ') : 'Your order';
  return `${what}${amount ? `, ${amount} paid` : ''}`;
}

function thankYouEmail(c: ThankYouContent): { subject: string; html: string; text: string } {
  const greeting = greetingLine(c.buyerFirstName);
  const lines = expectationLines(c);
  const purchase = purchaseLine(c);
  const p = P_STYLE;
  const html = buyerEmailHtml(THANK_YOU_SUBJECT, `<p style="${p}">${escapeHtml(greeting)}</p>
        ${lines.map((l) => `<p style="${p}">${escapeHtml(l)}</p>`).join('\n        ')}
        <p style="${p}"><strong style="color:#2c4a38;">${escapeHtml(purchase)}</strong></p>
        <p style="font-family:Jost,Helvetica,Arial,sans-serif;font-size:13px;color:#8aa898;margin:8px 0;">Order reference: ${escapeHtml(c.orderId)}</p>
        ${c.receiptUrl ? `<p style="font-family:Jost,Helvetica,Arial,sans-serif;font-size:13px;margin:8px 0;"><a href="${escapeAttr(c.receiptUrl)}" style="color:#5C8B6E;">View your Square receipt</a></p>` : ''}`);
  const text = [
    greeting,
    ...lines,
    purchase,
    `Order reference: ${c.orderId}`,
    ...(c.receiptUrl ? [`Square receipt: ${c.receiptUrl}`] : []),
    SIGN_OFF_TEXT,
  ].join('\n\n');
  return { subject: THANK_YOU_SUBJECT, html, text };
}

/** Email 5 of #26's approved wording, word for word: "When they pay", a confirmed custom order. */
function paidCustomEmail(c: PaidCustomOrder): { subject: string; html: string; text: string } {
  const lines = [
    `Hi${c.firstName ? ` ${c.firstName}` : ''},`,
    'Thank you for your purchase! We received your payment and we are ready to start on your custom set.',
    `It ships by ${longDate(c.shipBy)}. We will email your tracking number when it is on the way.`,
  ];
  return {
    subject: THANK_YOU_SUBJECT,
    html: buyerEmailHtml(THANK_YOU_SUBJECT, lines.map((l) => `<p style="${P_STYLE}">${escapeHtml(l)}</p>`).join('\n        ')),
    text: [...lines, SIGN_OFF_TEXT].join('\n\n'),
  };
}

export const P_STYLE = 'font-family:Jost,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55;color:#5a7a68;margin:0 0 14px;';
export const SIGN_OFF_TEXT = 'With love,\nFrom Our Hand To Yours';

/**
 * The site emails' shell: Playfair heading, Jost body, cream background, italic sign-off, no marketing
 * footer. An empty heading leaves the heading out (the gift card email, src/lib/gift-delivery.ts, has none).
 */
export function buyerEmailHtml(heading: string, body: string): string {
  return `<!DOCTYPE html><html><head><link href="https://fonts.googleapis.com/css2?family=Jost&family=Playfair+Display:ital@0;1&display=swap" rel="stylesheet"></head>
  <body style="font-family:Jost,Helvetica,Arial,sans-serif;color:#5a7a68;background:#F5F0E8;padding:40px;">
    <table style="max-width:560px;margin:0 auto;background:#fefdfb;border-radius:12px;padding:32px;border:1px solid #b8d4c4;">
      <tr><td>
        ${heading ? `<h1 style="font-family:'Playfair Display',Georgia,serif;font-size:24px;margin:0 0 16px;color:#2c4a38;">${escapeHtml(heading)}</h1>` : ''}
        ${body}
        <hr style="border:none;border-top:1px solid #b8d4c4;margin:24px 0;">
        <p style="font-family:'Playfair Display',Georgia,serif;font-size:15px;color:#2c4a38;font-style:italic;margin:0;">With love,<br>From Our Hand To Yours</p>
      </td></tr>
    </table>
  </body></html>`;
}

/**
 * The buyer's second gift email, once the recipient's gift email is sent (src/lib/gift-delivery.ts
 * deliverGift, at payment and in the cron). Sent to the buyer the thank-you stored in buyer_emails,
 * once per order (claimed on delivered_note_sent_at). No thank-you sent (no buyer email, a buyer
 * suppressed at payment, or a thank-you that failed, which sendBuyerThankYou's retry makes good):
 * logged and skipped. A failed send throws, the claim kept as nothing tries it again; the caller logs it.
 */
export async function sendGiftDeliveredNote(env: Env, orderId: string): Promise<void> {
  // A gift order's thank-you is a set order's, which stores no recipient: its name is on the gift row.
  const row = await env.DB.prepare(
    `SELECT b.buyer_email, b.recipient_first_name, g.gift_kind, g.recipient_name
       FROM buyer_emails b LEFT JOIN gift_card_activations g ON g.square_order_id = b.order_id
       WHERE b.order_id = ?`
  ).bind(orderId).first<{ buyer_email: string; recipient_first_name: string; gift_kind: string | null; recipient_name: string | null }>();
  if (!row) {
    safeLog('buyer_email.skipped', { reason: 'no_thank_you_sent', order_id: orderId, kind: 'gift_delivered' });
    return;
  }
  const suppressed = await env.DB.prepare(`SELECT 1 FROM suppression_list WHERE email = ? LIMIT 1`).bind(row.buyer_email.toLowerCase()).first();
  if (suppressed) {
    safeLog('buyer_email.skipped', { reason: 'suppressed', order_id: orderId, kind: 'gift_delivered' });
    return;
  }
  const claim = await env.DB.prepare(
    `UPDATE buyer_emails SET delivered_note_sent_at = unixepoch()
       WHERE order_id = ? AND delivered_note_sent_at IS NULL
       RETURNING order_id`
  ).bind(orderId).first<{ order_id: string }>();
  if (!claim) return; // Already sent for this order.

  const giftOrder = row.gift_kind === 'gift_order';
  const recipientFirstName = giftOrder ? firstWord(row.recipient_name ?? '') : row.recipient_first_name;
  const result = await sendEmail(env, { to: row.buyer_email, ...giftDeliveredEmail(recipientFirstName, giftOrder) });
  if (!result.ok) throw new Error(`buyer gift-delivered email failed: ${result.error ?? 'send_failed'}`);
}

/** The callers' log for a note that threw: it never changes the gift's or the thank-you's outcome. */
export function logGiftDeliveredNoteFailure(orderId: string, err: unknown): void {
  safeLog('buyer_email.failed', { order_id: orderId, kind: 'gift_delivered', error: err instanceof Error ? err.message : String(err) });
}

/**
 * "Bea has received your gift" / "Bea has received the gift card email." (a gift order, #25:
 * "Bea has received your gift email."); "Your recipient" with no name.
 */
function giftDeliveredEmail(recipientFirstName: string, giftOrder: boolean): { subject: string; html: string; text: string } {
  const who = recipientFirstName || 'Your recipient';
  const subject = `${who} has received your gift`;
  const line = giftOrder ? `${who} has received your gift email.` : `${who} has received the gift card email.`;
  return {
    subject,
    html: buyerEmailHtml(subject, `<p style="${P_STYLE}">${escapeHtml(line)}</p>`),
    text: [line, SIGN_OFF_TEXT].join('\n\n'),
  };
}

/** A parseDeliverOn date, 2027-01-15, as "January 15, 2027". */
export function longDate(ymd: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' }).format(new Date(`${ymd}T00:00:00Z`));
}
