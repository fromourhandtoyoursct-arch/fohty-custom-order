import { isStudioUser, orderStatus } from './admin';
import { alertFirstName } from './alerts';
import { buyerEmailHtml, longDate, P_STYLE, SIGN_OFF_TEXT } from './buyer-emails';
import { escapeAttr, escapeHtml, sendEmail } from './email';
import { parseDeliverOn } from './gift-delivery';
import { formatMoneyCents } from './money';
import { squareFetch } from './square';
import { easternDate } from './version';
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

const FINGERS = [['thumb', 'Thumb'], ['index', 'Index'], ['middle', 'Middle'], ['ring', 'Ring'], ['pinky', 'Pinky']] as const;

/** Reads a saved brief; a field that is missing, of the wrong type or unreadable comes back blank. */
export function readBrief(json: string) {
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed as Record<string, unknown>;
  } catch { /* an unreadable brief lists with its blank fields */ }
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const fingers = raw.fingers && typeof raw.fingers === 'object' ? (raw.fingers as Record<string, unknown>) : {};
  return {
    name: [text(raw.firstName), text(raw.lastName)].filter(Boolean).join(' '),
    email: text(raw.email),
    phone: text(raw.phone),
    shape: text(raw.shape),
    length: text(raw.length),
    quantity: text(raw.quantity),
    deadline: text(raw.deadline),
    styles: list(raw.styles).join(', '),
    finishes: list(raw.finishes).join(', '),
    uniformity: text(raw.uniformity),
    fingers: FINGERS.map(([key, label]) => [label, text(fingers[key])] as const),
    dreamDesign: text(raw.dreamDesign),
    // A list, not joined: photo i is stored at `${ref}/${i}` (lib/order-photos.ts).
    photos: list(raw.photoNames),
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
 * The buyer's email is prefilled so Square's payment carries it. Square errors throw.
 */
export async function createCustomOrderPayLink(
  env: Env, order: { id: string; email: string }, amountCents: number
): Promise<{ url: string; id: string; orderId: string }> {
  const resp = await squareFetch<{ payment_link?: { url?: string; id?: string; order_id?: string } }>(env, '/v2/online-checkout/payment-links', {
    method: 'POST',
    idempotencyKey: crypto.randomUUID(),
    body: {
      order: {
        location_id: env.SQUARE_LOCATION_ID,
        reference_id: order.id,
        line_items: [{ name: 'Custom set', quantity: '1', base_price_money: { amount: amountCents, currency: 'USD' } }],
        metadata: { fothy_kind: 'custom_order', fothy_custom_order_id: order.id },
        // Square adds the tax; none is set here.
        pricing_options: { auto_apply_taxes: true },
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
  | { kind: 'not-open' }
  | { kind: 'square-failed' }
  | { kind: 'email-failed'; url: string; email: string }
  | { kind: 'sent'; url: string; email: string; cents: number; shipBy: string };

/**
 * The studio's Confirm on a New or In progress custom order (#26): saves the price and ship-by
 * date, makes the order's Square payment link and emails the buyer the approved confirmation.
 * Not the studio, or no such order: not-found, nothing saved. The order is claimed (confirmed_at
 * set only where it is still empty and the status is still the one read) before Square is called,
 * so a second press, two at once, or a press after the status dropdown set it back to In progress
 * makes no second link and sends no second email. A Square failure releases the claim; a failed
 * email is reported with the link, which stays made.
 */
export async function confirmCustomOrder(
  env: Env, userId: number | null | undefined, id: string, priceText: string, shipByText: string, now: Date
): Promise<ConfirmResult> {
  if (!(await isStudioUser(env.DB, userId))) return { kind: 'not-found' };
  const order = await env.DB.prepare(`SELECT id, email, status, brief_json, confirmed_at FROM custom_orders WHERE id = ?`)
    .bind(id).first<{ id: string; email: string; status: string; brief_json: string; confirmed_at: number | null }>();
  if (!order) return { kind: 'not-found' };
  const status = orderStatus(order.status);
  if (order.confirmed_at !== null || (status !== 'new' && status !== 'in-progress')) return { kind: 'not-open' };
  const cents = parseDollarsToCents(priceText);
  if (cents === null) return { kind: 'bad-price' };
  const shipBy = parseDeliverOn(shipByText);
  if (shipBy === null || shipBy < easternDate(now)) return { kind: 'bad-date' };

  const confirmedAt = Math.floor(now.getTime() / 1000);
  const claim = await env.DB.prepare(
    `UPDATE custom_orders SET status = 'confirmed', price_cents = ?, ship_by = ?, confirmed_at = ?
       WHERE id = ? AND status = ? AND confirmed_at IS NULL RETURNING id`
  ).bind(cents, shipBy, confirmedAt, order.id, order.status).first<{ id: string }>();
  if (!claim) return { kind: 'not-open' };

  let link: { url: string; id: string; orderId: string };
  try {
    link = await createCustomOrderPayLink(env, order, cents);
  } catch (err) {
    console.warn('custom_order.confirm.square_failed', { order_id: order.id, error: err instanceof Error ? err.message : String(err) });
    await env.DB.prepare(
      `UPDATE custom_orders SET status = ?, price_cents = NULL, ship_by = NULL, confirmed_at = NULL WHERE id = ?`
    ).bind(order.status, order.id).run();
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
