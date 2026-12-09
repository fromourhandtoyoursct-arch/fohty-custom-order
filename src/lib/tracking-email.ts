/**
 * Tracking email: when Square marks a shipment fulfillment shipped with a tracking
 * number (order.fulfillment.updated webhook), email the buyer the carrier and number.
 *
 * The webhook payload carries no tracking number, so the order is read from Square.
 * Each fulfillment is claimed in tracking_emails before its email is sent, so a
 * repeated or retried webhook sends nothing more. A fulfillment with no tracking
 * number is not claimed, so a later update that adds one still sends. A send that
 * fails releases the claim and throws: the webhook is marked failed and Square's
 * retry tries again.
 */
import { escapeAttr, escapeHtml, sendEmail } from './email';
import { safeLog } from './redact';
import { squareFetch } from './square';
import type { Env } from '../types';

interface SquareFulfillment {
  uid?: string;
  type?: string;
  state?: string;
  shipment_details?: {
    carrier?: string;
    tracking_number?: string;
    tracking_url?: string;
    shipped_at?: string;
    recipient?: { email_address?: string };
  };
}

interface SquareOrderPayload {
  order?: { id?: string; fulfillments?: SquareFulfillment[] };
}

interface Shipment {
  carrier: string;
  trackingNumber: string;
  trackingUrl: string;
}

export async function sendTrackingForOrder(env: Env, orderId: string): Promise<void> {
  const resp = await squareFetch<SquareOrderPayload>(env, `/v2/orders/${encodeURIComponent(orderId)}`);
  for (const f of resp.order?.fulfillments ?? []) {
    const d = f.shipment_details;
    const trackingNumber = (d?.tracking_number ?? '').trim();
    const shipped = f.state === 'COMPLETED' || Boolean(d?.shipped_at);
    if (f.type !== 'SHIPMENT' || !f.uid || !shipped || !trackingNumber) continue;

    const to = await buyerEmail(env, orderId, d?.recipient?.email_address);
    if (!to) {
      safeLog('tracking_email.skipped', { reason: 'no_buyer_email', order_id: orderId });
      continue;
    }
    const claim = await env.DB.prepare(
      `INSERT INTO tracking_emails (square_order_id, fulfillment_uid, tracking_number)
         VALUES (?, ?, ?)
         ON CONFLICT(square_order_id, fulfillment_uid) DO NOTHING
         RETURNING fulfillment_uid`
    ).bind(orderId, f.uid, trackingNumber).first<{ fulfillment_uid: string }>();
    if (!claim) continue; // Already sent for this fulfillment.

    const shipment = { carrier: (d?.carrier ?? '').trim(), trackingNumber, trackingUrl: (d?.tracking_url ?? '').trim() };
    const result = await sendEmail(env, { to, ...trackingEmail(shipment) });
    if (!result.ok) {
      await env.DB.prepare(`DELETE FROM tracking_emails WHERE square_order_id = ? AND fulfillment_uid = ?`).bind(orderId, f.uid).run();
      throw new Error(`tracking email failed: ${result.error ?? 'send_failed'}`);
    }
  }
}

/** The buyer's email from our checkout's cart, else the email Square holds for the shipment. */
async function buyerEmail(env: Env, orderId: string, squareEmail: string | undefined): Promise<string | null> {
  const row = await env.DB.prepare(
    `SELECT c.email FROM checkout_attempts a JOIN carts c ON c.id = a.cart_id
       WHERE a.square_order_id = ? AND c.email IS NOT NULL LIMIT 1`
  ).bind(orderId).first<{ email: string }>();
  return row?.email || squareEmail?.trim() || null;
}

function trackingEmail(s: Shipment): { subject: string; html: string; text: string } {
  const carrierText = s.carrier ? `${s.carrier} tracking number` : 'Tracking number';
  // Link only a web address, never a javascript: or other scheme from the payload.
  const link = /^https?:\/\//i.test(s.trackingUrl)
    ? `<p style="text-align:center;margin:24px 0;"><a href="${escapeAttr(s.trackingUrl)}" style="display:inline-block;background:#96c8aa;color:#fefdfb;padding:12px 24px;border-radius:6px;text-decoration:none;font-weight:500;">Track your package</a></p>`
    : '';
  const html = `<!DOCTYPE html><html><body style="font-family:Helvetica,Arial,sans-serif;color:#2c4a38;background:#F5F0E8;padding:40px;">
    <table style="max-width:560px;margin:0 auto;background:#fefdfb;border-radius:12px;padding:32px;border:1px solid #b8d4c4;">
      <tr><td>
        <h1 style="font-family:Georgia,serif;font-size:24px;margin:0 0 16px;color:#2c4a38;">Your order has shipped</h1>
        <p style="font-size:15px;line-height:1.55;">Your set has left the studio and is on its way to you.</p>
        ${s.carrier ? `<p style="font-size:15px;margin:8px 0;"><strong>Carrier:</strong> ${escapeHtml(s.carrier)}</p>` : ''}
        <p style="font-size:15px;margin:8px 0;"><strong>Tracking number:</strong> ${escapeHtml(s.trackingNumber)}</p>
        ${link}
        <hr style="border:none;border-top:1px solid #b8d4c4;margin:24px 0;">
        <p style="font-size:13px;color:#8aa898;font-style:italic;">With love,<br>From Our Hand To Yours</p>
      </td></tr>
    </table>
  </body></html>`;
  const text = `Your order has shipped. ${carrierText}: ${s.trackingNumber}.${link ? ` Track it: ${s.trackingUrl}` : ''}\n\nWith love,\nFrom Our Hand To Yours`;
  return { subject: 'Your order has shipped: From Our Hand To Yours', html, text };
}
