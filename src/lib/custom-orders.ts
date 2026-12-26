import { isConfirmable, isStudioUser, orderStatus, STUDIO_EMAIL } from './admin';
import { alertFirstName } from './alerts';
import { buyerEmailHtml, longDate, P_STYLE, SIGN_OFF_TEXT } from './buyer-emails';
import { escapeAttr, escapeHtml, sendEmail } from './email';
import { parseDeliverOn } from './gift-delivery';
import { formatMoneyCents } from './money';
import { sizesLine } from './nail-sizes';
import { SquareApiError, squareFetch } from './square';
import { orderTax } from './tax';
import { stateCode } from './us-states';
import { easternDate, formatEastern } from './version';
import type { Env } from '../types';

/**
 * The custom_orders table (migrations/0002_custom_orders.sql), created on
 * first use too, so a database the migration has not reached still works.
 */
export async function ensureCustomOrdersTable(db: D1Database): Promise<void> {
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS custom_orders (
      id TEXT PRIMARY KEY, user_id INTEGER, email TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'awaiting-review', brief_json TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    )`
  ).run().catch(() => undefined);
}

/** The fingers of step 3 as [key, label]: the form's `finger_<key>` and `color_<key>` fields and the saved JSON's keys. */
export const FINGERS = [['thumb', 'Thumb'], ['index', 'Index'], ['middle', 'Middle'], ['ring', 'Ring'], ['pinky', 'Pinky']] as const;

/** The color picker's "Quick picks" (#43), as [code, name read by screen readers], in the approved mockup's order. */
export const QUICK_PICKS = [
  ['#FFFFFF', 'White'], ['#F3E3D7', 'Nude'], ['#F4C6CF', 'Light pink'], ['#E88FA5', 'Pink'],
  ['#C8203F', 'Red'], ['#7A1F35', 'Burgundy'], ['#F28C5B', 'Coral'], ['#F6D365', 'Yellow'],
  ['#7FB08F', 'Sage green'], ['#9FD3C7', 'Mint'], ['#8FB7E3', 'Sky blue'], ['#27406B', 'Navy'],
  ['#B9A0DC', 'Lavender'], ['#8A6A52', 'Brown'], ['#9A9A9A', 'Grey'], ['#111111', 'Black'],
] as const;

/** A finger's color as sent or saved: a `#RRGGBB` code, or '' for any other value (#43). */
export function fingerColor(v: unknown): string {
  return typeof v === 'string' && /^#[0-9A-Fa-f]{6}$/.test(v) ? v : '';
}

/** Reads a saved brief; a field that is missing, of the wrong type or unreadable comes back blank. */
export function readBrief(json: string) {
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed as Record<string, unknown>;
  } catch { /* an unreadable brief lists with its blank fields */ }
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
  const fingers = obj(raw.fingers);
  const colors = obj(raw.fingerColors);
  return {
    name: [text(raw.firstName), text(raw.lastName)].filter(Boolean).join(' '),
    email: text(raw.email),
    phone: text(raw.phone),
    // The 2-letter ship-to state (#50); '' for an order saved before it, or a saved value that is no state.
    state: stateCode(text(raw.state)) ?? '',
    shape: text(raw.shape),
    length: text(raw.length),
    // '' for an order sent before the size question (no answer), so it shows no size line.
    sizes: sizesLine(raw.nailSizes),
    quantity: text(raw.quantity),
    deadline: text(raw.deadline),
    styles: list(raw.styles).join(', '),
    finishes: list(raw.finishes).join(', '),
    uniformity: text(raw.uniformity),
    // [label, text, color]: color '' for a finger with none or an order saved before #43.
    fingers: FINGERS.map(([key, label]) => [label, text(fingers[key]), fingerColor(colors[key])] as const),
    dreamDesign: text(raw.dreamDesign),
    // A list, not joined: photo i is stored at `${ref}/${i}` (lib/order-photos.ts).
    photos: list(raw.photoNames),
    // The places in `photos` attached to the studio email (#49); [] for an order saved before it.
    attached: Array.isArray(raw.attachedPhotos) ? raw.attachedPhotos.filter((n): n is number => Number.isInteger(n)) : [],
  };
}

/** The studio's typed price in dollars ("65" or "65.00") as cents; null for anything else or zero. */
export function parseDollarsToCents(text: string): number | null {
  const m = /^(\d{1,5})(?:\.(\d{2}))?$/.exec(text.trim());
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number(m[2] ?? '0');
  return cents > 0 ? cents : null;
}

/**
 * Makes the Square payment link the studio sends a custom order's buyer. Its order
 * carries metadata fothy_kind custom_order and the custom order id, which is how the
 * payment webhook knows to send the custom thank-you (src/lib/buyer-emails.ts).
 * The buyer's email is prefilled so Square's payment carries it. The tax comes from the
 * confirmed ship-to state (orderTax, src/lib/tax.ts). Square errors throw, as does a state or
 * SQUARE_CT_TAX_ID orderTax cannot use (before Square is called).
 */
export async function createCustomOrderPayLink(
  env: Env, order: { id: string; email: string }, amountCents: number, state: string
): Promise<{ url: string; id: string; orderId: string }> {
  const tax = orderTax(env.SQUARE_CT_TAX_ID, state);
  const resp = await squareFetch<{ payment_link?: { url?: string; id?: string; order_id?: string } }>(env, '/v2/online-checkout/payment-links', {
    method: 'POST',
    idempotencyKey: crypto.randomUUID(),
    body: {
      order: {
        location_id: env.SQUARE_LOCATION_ID,
        reference_id: order.id,
        line_items: [{ name: 'Custom set', quantity: '1', base_price_money: { amount: amountCents, currency: 'USD' } }],
        metadata: { fothy_kind: 'custom_order', fothy_custom_order_id: order.id },
        ...tax,
      },
      checkout_options: { ask_for_shipping_address: true, allow_tipping: false },
      pre_populated_data: { buyer_email: order.email },
    },
  });
  const link = resp.payment_link;
  if (!link?.url || !link.id || !link.order_id) throw new Error('square payment link: no url, id or order_id in the response');
  return { url: link.url, id: link.id, orderId: link.order_id };
}

export type ConfirmResult =
  | { kind: 'not-found' }
  | { kind: 'bad-price' }
  | { kind: 'bad-date' }
  | { kind: 'bad-state' }
  | { kind: 'not-open' }
  | { kind: 'square-failed' }
  | { kind: 'email-failed'; url: string; email: string }
  | { kind: 'sent'; url: string; email: string; cents: number; shipBy: string };

/**
 * The studio's Confirm on a New or In progress custom order, or one the sweep closed unpaid
 * (isConfirmable, which then gets a new link) (#26): saves the price, ship-by
 * date and ship-to state (into the brief, #50), makes the order's Square payment link and emails
 * the buyer the approved confirmation. A state that stateCode does not read (none, as on an order
 * sent before Step 1 asked for it) is bad-state: nothing saved, made or sent.
 * Not the studio, or no such order: not-found, nothing saved. The order is claimed (confirmed_at
 * set only where it, closed_at and the status are still the ones read) before Square is called,
 * so a second press, two at once, or a press after the status dropdown set it back to In progress
 * makes no second link and sends no second email. A Square failure releases the claim; a failed
 * email is reported with the link, which stays made.
 */
export async function confirmCustomOrder(
  env: Env, userId: number | null | undefined, id: string, priceText: string, shipByText: string, stateText: string, now: Date
): Promise<ConfirmResult> {
  if (!(await isStudioUser(env.DB, userId))) return { kind: 'not-found' };
  const order = await env.DB.prepare(
    `SELECT id, email, status, brief_json, price_cents, ship_by, confirmed_at, reminded_at, closed_at FROM custom_orders WHERE id = ?`
  ).bind(id).first<{
    id: string; email: string; status: string; brief_json: string; price_cents: number | null; ship_by: string | null;
    confirmed_at: number | null; reminded_at: number | null; closed_at: number | null;
  }>();
  if (!order) return { kind: 'not-found' };
  if (!isConfirmable({ ...order, status: orderStatus(order.status) })) return { kind: 'not-open' };
  const cents = parseDollarsToCents(priceText);
  if (cents === null) return { kind: 'bad-price' };
  const shipBy = parseDeliverOn(shipByText);
  if (shipBy === null || shipBy < easternDate(now)) return { kind: 'bad-date' };
  const state = stateCode(stateText);
  if (state === null) return { kind: 'bad-state' };

  const confirmedAt = Math.floor(now.getTime() / 1000);
  // A closed order is claimed by its closed_at, which the claim clears with its reminded_at.
  // The brief keeps the state confirmed here; the old brief is put back if Square fails.
  const claim = await env.DB.prepare(
    `UPDATE custom_orders SET status = 'confirmed', price_cents = ?, ship_by = ?, confirmed_at = ?, reminded_at = NULL, closed_at = NULL,
       brief_json = json_set(brief_json, '$.state', ?)
       WHERE id = ? AND status = ? AND confirmed_at IS ? AND closed_at IS ? RETURNING id`
  ).bind(cents, shipBy, confirmedAt, state, order.id, order.status, order.confirmed_at, order.closed_at).first<{ id: string }>();
  if (!claim) return { kind: 'not-open' };

  let link: { url: string; id: string; orderId: string };
  try {
    link = await createCustomOrderPayLink(env, order, cents, state);
  } catch (err) {
    console.warn('custom_order.confirm.square_failed', { order_id: order.id, error: err instanceof Error ? err.message : String(err) });
    await env.DB.prepare(
      `UPDATE custom_orders SET status = ?, price_cents = ?, ship_by = ?, confirmed_at = ?, reminded_at = ?, closed_at = ?, brief_json = ? WHERE id = ?`
    ).bind(order.status, order.price_cents, order.ship_by, order.confirmed_at, order.reminded_at, order.closed_at, order.brief_json, order.id).run();
    return { kind: 'square-failed' };
  }
  await env.DB.prepare(`UPDATE custom_orders SET payment_link_id = ?, square_order_id = ? WHERE id = ?`)
    .bind(link.id, link.orderId, order.id).run();

  const firstName = alertFirstName(readBrief(order.brief_json).name);
  const result = await sendEmail(env, { to: order.email, ...confirmedEmail(firstName, cents, shipBy, link.url) });
  if (!result.ok) {
    console.warn('custom_order.confirm.email_failed', { order_id: order.id, error: result.error ?? 'send_failed' });
    return { kind: 'email-failed', url: link.url, email: order.email };
  }
  return { kind: 'sent', url: link.url, email: order.email, cents, shipBy };
}

/** A confirmed custom order as the paid thank-you reads it (src/lib/buyer-emails.ts sendBuyerThankYou). */
export interface PaidCustomOrder { shipBy: string; firstName: string; email: string }

/**
 * A paid Square order that is a confirmed custom order's (custom_orders.square_order_id, set by
 * confirmCustomOrder): marks it Paid with paid_at, once (a repeated payment event moves neither),
 * and returns its ship-by date, buyer first name and email for the thank-you. Null for any other
 * order, or a custom order paid through a link with no confirmed ship-by date.
 */
export async function markCustomOrderPaid(db: D1Database, squareOrderId: string, now: Date): Promise<PaidCustomOrder | null> {
  await db.prepare(`UPDATE custom_orders SET status = 'paid', paid_at = ? WHERE square_order_id = ? AND paid_at IS NULL`)
    .bind(Math.floor(now.getTime() / 1000), squareOrderId).run();
  const row = await db.prepare(`SELECT email, brief_json, ship_by FROM custom_orders WHERE square_order_id = ? LIMIT 1`)
    .bind(squareOrderId).first<{ email: string; brief_json: string; ship_by: string | null }>();
  if (!row?.ship_by) return null;
  return { shipBy: row.ship_by, firstName: alertFirstName(readBrief(row.brief_json).name), email: row.email };
}

/** Email 2 of #26's approved wording, word for word: "When you press Confirm". */
export function confirmedEmail(firstName: string, cents: number, shipBy: string, url: string): { subject: string; html: string; text: string } {
  const subject = 'Your custom order is confirmed';
  const hi = `Hi${firstName ? ` ${firstName}` : ''},`;
  const price = `Price: ${formatMoneyCents(cents)}, plus shipping and tax`;
  const ships = `Ships by: ${longDate(shipBy)}`;
  const pay = 'To save your spot, please pay within 48 hours:';
  const lines = [hi, 'Good news! We can make your custom set.', price, ships];
  const last = 'We start making your set once payment is received. Custom orders are final sale.';
  const p = (l: string) => `<p style="${P_STYLE}">${escapeHtml(l)}</p>`;
  const html = buyerEmailHtml(subject, `${lines.map(p).join('\n        ')}
        <p style="${P_STYLE}">${escapeHtml(pay)} <a href="${escapeAttr(url)}" style="color:#5C8B6E;">Pay for my set</a></p>
        ${p(last)}`);
  const text = [...lines, `${pay} ${url}`, last, SIGN_OFF_TEXT].join('\n\n');
  return { subject, html, text };
}

/** Email 3 of #26's approved wording, word for word: "After 24 hours, if not paid". openUntil is the day and time. */
export function reminderEmail(firstName: string, openUntil: string, url: string): { subject: string; html: string; text: string } {
  const subject = 'Your custom set is waiting for you';
  const first = [`Hi${firstName ? ` ${firstName}` : ''},`, 'A friendly reminder that your custom set is confirmed and waiting for payment.'];
  const open = `Your payment link is open until ${openUntil}:`;
  const last = 'Questions? Just reply to this email.';
  const p = (l: string) => `<p style="${P_STYLE}">${escapeHtml(l)}</p>`;
  const html = buyerEmailHtml(subject, `${first.map(p).join('\n        ')}
        <p style="${P_STYLE}">${escapeHtml(open)} <a href="${escapeAttr(url)}" style="color:#5C8B6E;">Pay for my set</a></p>
        ${p(last)}`);
  const text = [...first, `${open} ${url}`, last, SIGN_OFF_TEXT].join('\n\n');
  return { subject, html, text };
}

/** Email 4 of #26's approved wording, word for word: "After 48 hours, if not paid". */
export function closedEmail(firstName: string): { subject: string; html: string; text: string } {
  const subject = 'Your custom order has closed';
  const lines = [
    `Hi${firstName ? ` ${firstName}` : ''},`,
    'We did not receive payment for your custom set, so the order has closed. You have not been charged.',
    'Still want it? Just reply to this email and we will check our schedule and send you a new link.',
  ];
  const html = buyerEmailHtml(subject, lines.map((l) => `<p style="${P_STYLE}">${escapeHtml(l)}</p>`).join('\n        '));
  return { subject, html, text: [...lines, SIGN_OFF_TEXT].join('\n\n') };
}

const REMIND_AFTER_SEC = 24 * 3600;
const CLOSE_AFTER_SEC = 48 * 3600;
/**
 * The statuses of a confirmed order the sweep still reminds and closes: Confirmed, or New and In progress,
 * which the studio's dropdown can set on it while its link stays live. Paid, Closed, Done and Spam are left.
 */
const SWEPT_STATUSES = `status IN ('new', 'in-progress', 'confirmed')`;

/** A Square order reads as paid once it is completed or carries a tender (a payment Square took). */
function squareOrderPaid(order: { state?: string; tenders?: unknown[] } | undefined): boolean {
  return order?.state === 'COMPLETED' || (order?.tenders?.length ?? 0) > 0;
}

/**
 * Cron, hourly (src/index.ts): each confirmed, unpaid custom order 24 hours after its Confirm gets one
 * reminder (email 3, claimed by reminded_at); at 48 hours its Square payment link is deleted, which is
 * what stops a late payment, then the order shows Closed (closed_at) and the buyer gets email 4. The
 * Square order is read first: one that reads as paid, or cannot be read, is left alone. A link Square
 * refuses to delete leaves the order open and emails the studio; the next hour tries again. A link
 * already gone (404) counts as deleted. A confirmed order the status dropdown set back to New or In
 * progress (SWEPT_STATUSES) is swept too, as its link is still live.
 * The buyer's replies (both emails say "just reply") go to the studio.
 */
export async function sweepCustomOrders(env: Env, now: Date): Promise<{ scanned: number; reminded: number; closed: number; failed: number }> {
  const nowSec = Math.floor(now.getTime() / 1000);
  const rows = await env.DB.prepare(
    `SELECT id, email, brief_json, payment_link_id, square_order_id, confirmed_at, reminded_at FROM custom_orders
       WHERE ${SWEPT_STATUSES} AND paid_at IS NULL AND closed_at IS NULL
         AND payment_link_id IS NOT NULL AND square_order_id IS NOT NULL AND confirmed_at <= ?
       ORDER BY confirmed_at ASC LIMIT 50`
  ).bind(nowSec - REMIND_AFTER_SEC).all<{
    id: string; email: string; brief_json: string; payment_link_id: string; square_order_id: string; confirmed_at: number; reminded_at: number | null;
  }>();
  const list = rows.results ?? [];
  let reminded = 0;
  let closed = 0;
  let failed = 0;
  for (const o of list) {
    const due = o.confirmed_at <= nowSec - CLOSE_AFTER_SEC;
    if (!due && o.reminded_at !== null) continue;
    const error = (err: unknown) => (err instanceof Error ? err.message : String(err));
    let paid: boolean;
    try {
      paid = squareOrderPaid((await squareFetch<{ order?: { state?: string; tenders?: unknown[] } }>(env, `/v2/orders/${encodeURIComponent(o.square_order_id)}`)).order);
    } catch (err) {
      console.warn('custom_order.sweep.order_read_failed', { order_id: o.id, error: error(err) });
      failed += 1;
      continue;
    }
    // Paid: the payment webhook marks it Paid; the sweep never reminds or closes it.
    if (paid) continue;
    const firstName = alertFirstName(readBrief(o.brief_json).name);

    if (due) {
      try {
        await squareFetch(env, `/v2/online-checkout/payment-links/${encodeURIComponent(o.payment_link_id)}`, { method: 'DELETE' });
      } catch (err) {
        // 404: the link is already gone (the studio deleted it in Square, as the alert below offers), so it closes.
        const gone = err instanceof SquareApiError && err.status === 404;
        if (!gone) {
          console.warn('custom_order.sweep.link_delete_failed', { order_id: o.id, error: error(err) });
          failed += 1;
          await sendEmail(env, {
            to: STUDIO_EMAIL,
            subject: `Custom order ${o.id} could not be closed`,
            html: `<p>Custom order <code>${escapeHtml(o.id)}</code> is 48 hours past its Confirm and unpaid, but Square would not delete its payment link <code>${escapeHtml(o.payment_link_id)}</code>, so the buyer can still pay and the order stays open. The sweep tries again each hour; you can also delete the link in Square.</p>
           <p>Error: ${escapeHtml(error(err))}</p>`,
          });
          continue;
        }
      }
      const claim = await env.DB.prepare(
        `UPDATE custom_orders SET status = 'closed', closed_at = ? WHERE id = ? AND ${SWEPT_STATUSES} AND paid_at IS NULL AND closed_at IS NULL RETURNING id`
      ).bind(nowSec, o.id).first();
      if (!claim) continue;
      const res = await sendEmail(env, { to: o.email, replyTo: STUDIO_EMAIL, ...closedEmail(firstName) });
      if (res.ok) closed += 1;
      else failed += 1;
      continue;
    }

    let url: string | undefined;
    try {
      url = (await squareFetch<{ payment_link?: { url?: string } }>(env, `/v2/online-checkout/payment-links/${encodeURIComponent(o.payment_link_id)}`)).payment_link?.url;
      if (!url) throw new Error('square payment link: no url in the response');
    } catch (err) {
      console.warn('custom_order.sweep.link_read_failed', { order_id: o.id, error: error(err) });
      failed += 1;
      continue;
    }
    const claim = await env.DB.prepare(
      `UPDATE custom_orders SET reminded_at = ? WHERE id = ? AND ${SWEPT_STATUSES} AND reminded_at IS NULL AND paid_at IS NULL RETURNING id`
    ).bind(nowSec, o.id).first();
    if (!claim) continue;
    const openUntil = formatEastern(new Date((o.confirmed_at + CLOSE_AFTER_SEC) * 1000));
    const res = await sendEmail(env, { to: o.email, replyTo: STUDIO_EMAIL, ...reminderEmail(firstName, openUntil, url) });
    if (res.ok) reminded += 1;
    else failed += 1;
  }
  return { scanned: list.length, reminded, closed, failed };
}
