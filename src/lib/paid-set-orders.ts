/**
 * A paid bag order's Ready to ship sets and the studio's "New paid order" email (#51), both once per
 * order from the payment webhook (src/routes/webhooks-square.ts). A bag order (paidOrderKind 'set', also the
 * thank-you's set kind in src/lib/buyer-emails.ts) is a shop cart checkout (a checkout_attempts row
 * whose cart is not a quiz plan) that is not a gift or custom order; those and quiz plans get neither.
 *
 * takeReadySets switches off, in one D1 batch (a transaction), each set of the order the studio had
 * switched to Ready to ship at /admin/sets (src/lib/ready-sets.ts), and stores what it took in
 * paid_set_orders (migrations/0016_paid_set_orders.sql). A set another order took first is no longer
 * ready, so this order takes nothing for it and that line is made to order. A set wanted more than
 * once (one line, or two sizes) is made to order and stays on, as the switch means one set on hand
 * (bagAllReady, src/lib/shipping-timing.ts). The buyer's thank-you reads what was taken (takenSetIds).
 *
 * sendStudioOrderEmail is claimed in studio_order_emails before it is sent; a failed send releases the
 * claim and throws, so Square's retry sends it (the thank-you's own claim stops a second buyer email).
 */
import { STUDIO_EMAIL } from './admin';
import { squareOrderUrl } from './alerts';
import { escapeAttr, escapeHtml, sendEmail } from './email';
import { formatMoneyCents } from './money';
import { squareFetch, SquareApiError } from './square';
import { QUIZ_CART_PREFIX } from './style-quiz-orders';
import type { Env } from '../types';

interface SquareAddress {
  address_line_1?: string;
  address_line_2?: string;
  locality?: string;
  administrative_district_level_1?: string;
  postal_code?: string;
}

interface SquarePaidOrder {
  order?: {
    metadata?: Record<string, string>;
    total_money?: { amount?: number; currency?: string };
    line_items?: Array<{ name?: string; variation_name?: string; catalog_object_id?: string; quantity?: string; metadata?: Record<string, string> }>;
    fulfillments?: Array<{ shipment_details?: { recipient?: { display_name?: string; address?: SquareAddress } } }>;
  };
}

type PaidOrder = NonNullable<SquarePaidOrder['order']>;

export interface OrderCheckout {
  cart_id: string;
  email: string | null;
}

/** The order's checkout attempt (createPaymentLink) and its cart's email, or null when it has none. */
export async function orderCheckout(db: D1Database, orderId: string): Promise<OrderCheckout | null> {
  return db.prepare(
    `SELECT a.cart_id, c.email FROM checkout_attempts a LEFT JOIN carts c ON c.id = a.cart_id
       WHERE a.square_order_id = ? LIMIT 1`
  ).bind(orderId).first<OrderCheckout>();
}

export type PaidOrderKind = 'gift' | 'custom' | 'set';

/**
 * The paid order's kind, the one rule for the thank-you and the switch-off: a gift or custom order by its
 * Square metadata, else a bag ('set') order when it has a shop cart checkout (not a quiz plan); null for any other.
 */
export function paidOrderKind(meta: Record<string, string>, checkout: OrderCheckout | null): PaidOrderKind | null {
  const kind = meta['fothy_kind'];
  if (kind === 'gift_set' || kind === 'gift_subscription') return 'gift';
  if (kind === 'custom_order') return 'custom';
  return checkout && !checkout.cart_id.startsWith(QUIZ_CART_PREFIX) ? 'set' : null;
}

/** The Square order, or null when Square has none (404); any other failure throws. */
export async function fetchSquareOrder<O>(env: Env, orderId: string): Promise<O | null> {
  const resp = await squareFetch<{ order?: O }>(env, `/v2/orders/${encodeURIComponent(orderId)}`).catch((err: unknown) => {
    if (err instanceof SquareApiError && err.status === 404) return null;
    throw err;
  });
  return resp?.order ?? null;
}

/** The bag order's checkout and its Square order; null for any other order (no Square call without a checkout). */
async function paidBagOrder(env: Env, orderId: string): Promise<{ checkout: OrderCheckout; order: PaidOrder } | null> {
  const checkout = await orderCheckout(env.DB, orderId);
  if (!checkout) return null;
  const order = await fetchSquareOrder<PaidOrder>(env, orderId);
  return order && paidOrderKind(order.metadata ?? {}, checkout) === 'set' ? { checkout, order } : null;
}

/** Catalog lines are the sets; the shipping line has no catalog object. */
function setLines(order: PaidOrder) {
  return (order.line_items ?? []).filter((l) => l.catalog_object_id).map((l) => ({
    name: l.name ?? '',
    variation: l.variation_name ?? '',
    itemId: l.metadata?.['fothy_item_id'] ?? '',
    qty: Number.parseInt(l.quantity ?? '', 10) || 0,
  }));
}

/** Switches off this bag order's Ready to ship sets, once per order; see the file comment. */
export async function takeReadySets(env: Env, orderId: string): Promise<void> {
  const bag = await paidBagOrder(env, orderId);
  if (!bag) return;
  const qtyByItem = new Map<string, number>();
  for (const l of setLines(bag.order)) {
    if (l.itemId) qtyByItem.set(l.itemId, (qtyByItem.get(l.itemId) ?? 0) + l.qty);
  }
  const once = JSON.stringify([...qtyByItem].filter(([, n]) => n === 1).map(([id]) => id));
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO paid_set_orders (order_id, taken_json)
         SELECT ?, json_group_array(item_id) FROM ready_sets
           WHERE ready = 1 AND item_id IN (SELECT value FROM json_each(?))
         ON CONFLICT(order_id) DO NOTHING`
    ).bind(orderId, once),
    env.DB.prepare(
      `UPDATE ready_sets SET ready = 0, updated_at = unixepoch()
         WHERE ready = 1 AND item_id IN (SELECT value FROM json_each(
           (SELECT taken_json FROM paid_set_orders WHERE order_id = ? AND switched = 0)))`
    ).bind(orderId),
    env.DB.prepare(`UPDATE paid_set_orders SET switched = 1 WHERE order_id = ?`).bind(orderId),
  ]);
}

/** The item ids this order switched off (takeReadySets); empty when it took none or the switch-off failed. */
export async function takenSetIds(db: D1Database, orderId: string): Promise<Set<string>> {
  const rows = await db.prepare(
    `SELECT value AS item_id FROM paid_set_orders, json_each(paid_set_orders.taken_json) WHERE order_id = ?`
  ).bind(orderId).all<{ item_id: string }>();
  return new Set((rows.results ?? []).map((r) => r.item_id));
}

/** The studio's "New paid order" email for a bag order, once; `buyerEmail` is the payment's. */
export async function sendStudioOrderEmail(env: Env, orderId: string, buyerEmail: string): Promise<void> {
  const bag = await paidBagOrder(env, orderId);
  if (!bag) return;
  const { checkout, order } = bag;
  const taken = await takenSetIds(env.DB, orderId);

  const claim = await env.DB.prepare(
    `INSERT INTO studio_order_emails (order_id) VALUES (?) ON CONFLICT(order_id) DO NOTHING RETURNING order_id`
  ).bind(orderId).first<{ order_id: string }>();
  if (!claim) return; // Already sent for this order.

  const email = studioOrderEmail(orderId, order, taken, buyerEmail.trim() || (checkout.email ?? '').trim());
  const result = await sendEmail(env, { to: STUDIO_EMAIL, ...email });
  if (!result.ok) {
    await env.DB.prepare(`DELETE FROM studio_order_emails WHERE order_id = ?`).bind(orderId).run();
    throw new Error(`studio order email failed: ${result.error ?? 'send_failed'}`);
  }
}

function studioOrderEmail(orderId: string, order: PaidOrder, taken: Set<string>, buyerEmail: string): { subject: string; html: string; text: string } {
  const sets = setLines(order);
  const first = sets[0]?.name || 'a set';
  const subject = `New paid order: ${first}${sets.length > 1 ? ` and ${sets.length - 1} more` : ''}`;
  const setRows = sets.map((l) =>
    `${l.name || 'Set'}${l.variation ? ` (${l.variation})` : ''}, quantity ${l.qty}: ${taken.has(l.itemId) ? 'READY: pull this set' : 'MAKE this set'}`);
  const shipping = (order.line_items ?? []).find((l) => !l.catalog_object_id && l.name)?.name ?? 'Not on the Square order';
  const recipient = order.fulfillments?.find((f) => f.shipment_details?.recipient)?.shipment_details?.recipient;
  const a = recipient?.address;
  const address = a?.address_line_1
    ? [a.address_line_1, a.address_line_2, a.locality, [a.administrative_district_level_1, a.postal_code].filter(Boolean).join(' ')].filter(Boolean).join(', ')
    : '';
  const total = typeof order.total_money?.amount === 'number' ? formatMoneyCents(order.total_money.amount, order.total_money.currency ?? 'USD') : 'Not known';
  const details = [
    `Shipping: ${shipping}`,
    `Ship to: ${recipient?.display_name || 'No name on the Square order'}`,
    address ? `Address: ${address}` : 'The shipping address is missing from the Square order. Check it in Square before shipping.',
    `Buyer email: ${buyerEmail || 'Not given'}`,
    `Total: ${total}`,
    `Square order reference: ${orderId}`,
  ];
  const url = squareOrderUrl(orderId);
  const html = [
    `<p>${escapeHtml(subject)}</p>`,
    `<ul>${setRows.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>`,
    ...details.map((l) => `<p>${escapeHtml(l)}</p>`),
    `<p><a href="${escapeAttr(url)}">Open in Square</a></p>`,
  ].join('\n');
  return { subject, html, text: [...setRows, ...details, `Open in Square: ${url}`].join('\n\n') };
}
