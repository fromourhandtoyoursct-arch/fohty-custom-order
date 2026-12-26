/**
 * The studio's "tax may need a correction" email (#50): the tax of a bag, quiz plan or custom
 * order link is decided by the ship-to state we took (orderTax, src/lib/tax.ts), but the buyer can
 * still change the address on Square's page. When a paid order's Square shipping state is on the
 * other side of Connecticut from the state used (CT to another state, or another state to CT),
 * STUDIO_EMAIL gets one email with the order reference and both states. Nothing is refunded or
 * charged. A change that keeps the same side (NY to CO) changes no tax and sends nothing.
 *
 * The state used is checkout_attempts.tax_state (createPaymentLink) or a confirmed custom order's
 * brief_json.state (confirmCustomOrder); an order with neither (a gift card, a subscription, a link
 * made before #50) sends nothing. The email is claimed in tax_state_emails before it is sent, so a
 * repeated or retried webhook sends no second; a failed send releases the claim and throws, so
 * Square's retry tries again.
 */
import { STUDIO_EMAIL } from './admin';
import { squareOrderUrl } from './alerts';
import { escapeAttr, escapeHtml, sendEmail } from './email';
import { safeLog } from './redact';
import { squareFetch } from './square';
import { stateCode } from './us-states';
import type { Env } from '../types';

interface SquareOrderShipTo {
  order?: {
    fulfillments?: Array<{
      type?: string;
      shipment_details?: { recipient?: { address?: { administrative_district_level_1?: string } } };
    }>;
  };
}

/** The 2-letter state the order's tax was decided by, or null when we decided none. */
async function usedTaxState(db: D1Database, orderId: string): Promise<string | null> {
  const attempt = await db.prepare(
    `SELECT tax_state AS state FROM checkout_attempts WHERE square_order_id = ? AND tax_state IS NOT NULL LIMIT 1`
  ).bind(orderId).first<{ state: string }>();
  if (attempt) return attempt.state;
  const custom = await db.prepare(
    `SELECT json_extract(brief_json, '$.state') AS state FROM custom_orders
       WHERE square_order_id = ? AND confirmed_at IS NOT NULL LIMIT 1`
  ).bind(orderId).first<{ state: string | null }>();
  return custom?.state ?? null;
}

export async function sendTaxStateEmail(env: Env, orderId: string): Promise<void> {
  const used = await usedTaxState(env.DB, orderId);
  if (!used) return;
  const resp = await squareFetch<SquareOrderShipTo>(env, `/v2/orders/${encodeURIComponent(orderId)}`);
  const typed = resp.order?.fulfillments
    ?.find((f) => f.type === 'SHIPMENT' && f.shipment_details?.recipient?.address?.administrative_district_level_1)
    ?.shipment_details?.recipient?.address?.administrative_district_level_1;
  const shipped = stateCode(typed ?? '');
  if (!shipped) {
    safeLog('tax_state_email.skipped', { reason: 'no_ship_state', order_id: orderId });
    return;
  }
  if ((used === 'CT') === (shipped === 'CT')) return;

  const claim = await env.DB.prepare(
    `INSERT INTO tax_state_emails (square_order_id, used_state, shipped_state) VALUES (?, ?, ?)
       ON CONFLICT(square_order_id) DO NOTHING RETURNING square_order_id`
  ).bind(orderId, used, shipped).first<{ square_order_id: string }>();
  if (!claim) return; // Already sent for this order.

  const result = await sendEmail(env, { to: STUDIO_EMAIL, ...taxStateEmail(orderId, used, shipped) });
  if (!result.ok) {
    await env.DB.prepare(`DELETE FROM tax_state_emails WHERE square_order_id = ?`).bind(orderId).run();
    throw new Error(`tax state email failed: ${result.error ?? 'send_failed'}`);
  }
}

function taxStateEmail(orderId: string, used: string, shipped: string): { subject: string; html: string; text: string } {
  const subject = `Tax may need a correction: order ${orderId}`;
  const lines = [
    `Square order ${orderId} was paid with a shipping state that changes its sales tax.`,
    `State used for the tax: ${used}`,
    `Shipping state on Square: ${shipped}`,
    'The tax may need a correction. No refund or charge was made.',
  ];
  const url = squareOrderUrl(orderId);
  const html = `${lines.map((l) => `<p>${escapeHtml(l)}</p>`).join('\n')}\n<p><a href="${escapeAttr(url)}">Open in Square</a></p>`;
  return { subject, html, text: [...lines, `Open in Square: ${url}`].join('\n\n') };
}
