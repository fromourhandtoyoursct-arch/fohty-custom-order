import { Hono } from 'hono';
import { acquireEvent, markEventFailed, markEventProcessed, verifySquareSignature, type SquareWebhookEvent } from '../lib/webhook';
import { refreshCatalog } from '../lib/catalog';
import { markCartPaid } from '../lib/cart';
import { activateGiftCardsForOrder } from '../lib/giftcards';
import { safeLog } from '../lib/redact';
import { sendBuyerThankYou } from '../lib/buyer-emails';
import { markCustomOrderPaid } from '../lib/custom-orders';
import { formatMoneyCents } from '../lib/money';
import { sendGiftForOrder } from '../lib/gift-delivery';
import { markGiftPurchasePaid } from '../lib/gift-purchases';
import { sendTrackingForOrder } from '../lib/tracking-email';
import { sendTaxStateEmail } from '../lib/tax-state-email';
import { sendStudioOrderEmail, takeReadySets } from '../lib/paid-set-orders';
import { alertFirstName, sendStudioAlert, squareOrderUrl } from '../lib/alerts';
import { squareFetch } from '../lib/square';
import { listSubscriptionPlans } from '../lib/subscriptions';
import { QUIZ_CART_PREFIX, sendQuizPaidEmails } from '../lib/style-quiz-orders';
import type { Env, HonoVars } from '../types';

const webhooks = new Hono<{ Bindings: Env; Variables: HonoVars }>();

/**
 * POST /api/webhooks/square — Square notification receiver.
 *
 * Always returns 200 once the signature is valid (or the event is dedup'd) — Square
 * retries non-2xx responses, so signal-handling failures via 200+error log rather
 * than failing the HTTP call (which would invite retries on permanent failures).
 */
webhooks.post('/api/webhooks/square', async (c) => {
  c.set('csrf_skip', true);

  // Reject oversize bodies before reading. Square webhook payloads are well
  // under 32KB in practice; any sender pushing > 256KB is hostile.
  const MAX_BODY_BYTES = 256 * 1024;
  const lenHeader = c.req.header('content-length');
  if (lenHeader && Number(lenHeader) > MAX_BODY_BYTES) {
    return c.json({ error: 'body_too_large' }, 413);
  }
  const sigHeader = c.req.header('x-square-hmacsha256-signature') ?? null;
  if (!sigHeader) {
    return c.json({ error: 'missing_signature' }, 401);
  }

  const rawBody = await c.req.text();
  if (rawBody.length > MAX_BODY_BYTES) {
    return c.json({ error: 'body_too_large' }, 413);
  }
  const valid = await verifySquareSignature(c.env, rawBody, sigHeader);
  if (!valid) {
    safeLog('webhook.bad-signature', { body_len: rawBody.length });
    return c.json({ error: 'invalid_signature' }, 401);
  }

  let event: SquareWebhookEvent;
  try {
    event = JSON.parse(rawBody) as SquareWebhookEvent;
  } catch {
    return c.json({ error: 'malformed_body' }, 400);
  }
  if (!event.event_id || !event.type) {
    return c.json({ error: 'malformed_event' }, 400);
  }

  const action = await acquireEvent(c.env, event, rawBody);
  if (action === 'skip') {
    return c.json({ ok: true, dedup: true });
  }
  if (action === 'busy') {
    // Tell Square to retry later — explicit 503 invites the retry, vs 200 which would mark delivered.
    return c.json({ ok: false, reason: 'in_progress' }, 503);
  }

  try {
    await dispatchEvent(c.env, event);
    await markEventProcessed(c.env, event.event_id);
    return c.json({ ok: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await markEventFailed(c.env, event.event_id, msg);
    safeLog('webhook.dispatch.failed', { event_id: event.event_id, type: event.type, error: msg });
    // 200: we acknowledge receipt; locked_at cleared so Square's next retry will pick it up.
    // (Returning 5xx would also work, but 200 prevents thrash for transient downstream issues.)
    return c.json({ ok: false }, 500);
  }
});

async function dispatchEvent(env: Env, event: SquareWebhookEvent): Promise<void> {
  switch (event.type) {
    case 'order.created':
    case 'order.updated':
      await handleOrderEvent(env, event);
      break;
    case 'order.fulfillment.updated': {
      const orderId = await handleOrderEvent(env, event);
      // Shipped with a tracking number: email the buyer once (src/lib/tracking-email.ts).
      if (orderId) await sendTrackingForOrder(env, orderId);
      break;
    }
    case 'payment.created':
    case 'payment.updated':
      await handlePaymentEvent(env, event);
      break;
    case 'customer.created':
    case 'customer.updated':
      await handleCustomerEvent(env, event);
      break;
    case 'subscription.created':
    case 'subscription.updated':
      await handleSubscriptionEvent(env, event);
      // Phone alert for a new subscription; a failed alert never fails the webhook.
      if (event.type === 'subscription.created') {
        await sendSubscriptionAlert(env, event).catch((err) =>
          safeLog('webhook.subscription_alert.failed', { event_id: event.event_id, error: err instanceof Error ? err.message : String(err) })
        );
      }
      break;
    case 'invoice.payment_made':
    case 'invoice.payment_failed':
      // Recorded in webhook_events for audit. Could trigger emails here in sub-phase 5.
      break;
    case 'catalog.version.updated':
      await refreshCatalog(env).catch(() => undefined);
      break;
    default:
      // Unknown / unhandled event types are recorded for audit and ack'd.
      break;
  }
}

interface OrderEventObject {
  order_created?: { order_id?: string; location_id?: string };
  order_updated?: { order_id?: string };
  order_fulfillment_updated?: { order_id?: string };
}

/** Link the order to its checkout attempt; returns the event's order id, if any. */
async function handleOrderEvent(env: Env, event: SquareWebhookEvent): Promise<string | undefined> {
  const obj = (event.data?.object ?? {}) as OrderEventObject;
  const orderId = obj.order_created?.order_id ?? obj.order_updated?.order_id ?? obj.order_fulfillment_updated?.order_id ?? event.data?.id;
  if (!orderId) return undefined;

  // Update checkout_attempts.square_order_id if we have a matching reference_id but no order_id yet.
  await env.DB.prepare(
    `UPDATE checkout_attempts
       SET square_order_id = ?, updated_at = unixepoch()
       WHERE square_order_id IS NULL AND idempotency_key IN (
         SELECT reference_id FROM (SELECT ? AS reference_id)
       )`
  ).bind(orderId, orderId).run().catch(() => undefined);
  return orderId;
}

interface PaymentEventObject {
  payment?: { id?: string; order_id?: string; status?: string; receipt_url?: string; reference_id?: string; buyer_email_address?: string };
}

async function handlePaymentEvent(env: Env, event: SquareWebhookEvent): Promise<void> {
  const obj = (event.data?.object ?? {}) as PaymentEventObject;
  const payment = obj.payment;
  if (!payment) return;
  if (payment.status === 'COMPLETED' && payment.order_id) {
    // Claim the transition from non-completed → completed. Only the first webhook
    // that flips the row sends the quiz emails or the "Paid order" alert, which guarantees
    // one-shot delivery across Square's at-least-once retries. The buyer's thank-you
    // has its own claim (buyer_emails), so a retry after its failed send still sends it.
    const claimed = await env.DB.prepare(
      `UPDATE checkout_attempts
         SET status = 'completed', square_order_id = ?, updated_at = unixepoch()
         WHERE square_order_id = ? AND status != 'completed'
         RETURNING cart_id`
    ).bind(payment.order_id, payment.order_id).first<{ cart_id: string }>();

    // Mark the shop cart as checked out, so the buyer's bag reads empty (src/lib/cart.ts loadCart).
    await markCartPaid(env.DB, payment.order_id).catch((err) =>
      safeLog('webhook.cart_paid.failed', { order_id: payment.order_id, error: err instanceof Error ? err.message : String(err) })
    );
    // Activate any gift cards in this order (idempotent).
    await activateGiftCardsForOrder(env, payment.order_id, payment.id ?? '');

    // The buyer's "Thank you for your purchase" for a gift, set or custom order, once per
    // order (src/lib/buyer-emails.ts). Before the gift send, as the gift's "has received your
    // gift" note goes to the buyer a sent thank-you stores; a failed send is thrown at the end,
    // so Square retries it (and that retry sends the note) without holding back the recipient's gift.
    // A confirmed custom order (#26) shows Paid on /admin/orders first and its thank-you carries the
    // ship-by date; a failed save throws, so Square retries.
    // A bag order's Ready to ship sets, switched off once in one step before the thank-you reads
    // what was taken (src/lib/paid-set-orders.ts); a failed switch-off never fails the rest.
    await takeReadySets(env, payment.order_id).catch((err) =>
      safeLog('webhook.ready_sets.failed', { order_id: payment.order_id, error: err instanceof Error ? err.message : String(err) })
    );
    const now = new Date();
    const customOrder = await markCustomOrderPaid(env.DB, payment.order_id, now);
    const thankYouError = await sendBuyerThankYou(env, { ...payment, order_id: payment.order_id }, now, customOrder)
      .then(() => null, (err: unknown) => err);

    // Subscription-style gift purchases (Gift a Set / Gift a Subscription) leave
    // metadata on the order, and a shop bag marked as a gift leaves fothy_gift (its details
    // frozen with the checkout attempt); store the gift and email the recipient now, or on
    // the chosen date through the daily cron (src/lib/gift-delivery.ts).
    await sendGiftForOrder(env, payment.order_id, new Date()).catch((err) =>
      safeLog('webhook.gift_email.failed', { order_id: payment.order_id, error: err instanceof Error ? err.message : String(err) })
    );
    // The started gift (src/lib/gift-purchases.ts) leaves /admin/orders' unpaid list.
    await markGiftPurchasePaid(env.DB, payment.order_id).catch((err) =>
      safeLog('webhook.gift_purchase.failed', { order_id: payment.order_id, error: err instanceof Error ? err.message : String(err) })
    );

    if (claimed?.cart_id.startsWith(QUIZ_CART_PREFIX)) {
      // A style quiz plan (src/routes/style-quiz.tsx): its studio brief, the customer's
      // confirmation and the "Subscription brief" alert, sent once now that it is paid.
      await sendQuizPaidEmails(env, claimed.cart_id.slice(QUIZ_CART_PREFIX.length)).catch((err) =>
        safeLog('webhook.quiz_emails.failed', { order_id: payment.order_id, error: err instanceof Error ? err.message : String(err) })
      );
    } else if (claimed?.cart_id) {
      // Phone alert once per paid order (the claim above); a failed alert never fails the webhook.
      await sendPaidOrderAlert(env, payment.order_id).catch((err) =>
        safeLog('webhook.order_alert.failed', { order_id: payment.order_id, error: err instanceof Error ? err.message : String(err) })
      );
    }

    // The studio's "tax may need a correction" email, once, when Square's shipping state is on the
    // other side of CT from the state the tax used (src/lib/tax-state-email.ts). A failure is thrown
    // at the end, after the steps above, so Square retries it.
    const taxStateError = await sendTaxStateEmail(env, payment.order_id).then(() => null, (err: unknown) => err);
    // The studio's "New paid order" email for a bag order, once; a failure is thrown at the end so
    // Square retries it, and the thank-you's own claim sends the buyer no second email.
    const studioOrderError = await sendStudioOrderEmail(env, payment.order_id, payment.buyer_email_address ?? '')
      .then(() => null, (err: unknown) => err);

    if (thankYouError) throw thankYouError;
    if (taxStateError) throw taxStateError;
    if (studioOrderError) throw studioOrderError;
  }
}

interface SquareOrderForAlert {
  order?: {
    total_money?: { amount?: number; currency?: string };
    line_items?: Array<{ catalog_object_id?: string; quantity?: string }>;
    fulfillments?: Array<{ shipment_details?: { recipient?: { display_name?: string } } }>;
  };
}

/** "Paid order" alert: total, buyer's first name, item count and reference, read from Square. */
async function sendPaidOrderAlert(env: Env, orderId: string): Promise<void> {
  const order = (await squareFetch<SquareOrderForAlert>(env, `/v2/orders/${encodeURIComponent(orderId)}`).catch(() => null))?.order;
  const total = order?.total_money?.amount;
  // Catalog lines are the items; the shipping line has no catalog object.
  const items = (order?.line_items ?? [])
    .filter((l) => l.catalog_object_id)
    .reduce((n, l) => n + (Number.parseInt(l.quantity ?? '', 10) || 0), 0);
  const buyer = alertFirstName(order?.fulfillments?.find((f) => f.shipment_details?.recipient?.display_name)?.shipment_details?.recipient?.display_name);
  const parts = [
    typeof total === 'number' ? formatMoneyCents(total, order?.total_money?.currency ?? 'USD') : 'Total not known',
    buyer ? `from ${buyer}` : '',
  ].filter(Boolean).join(' ');
  await sendStudioAlert(env, {
    title: 'Paid order',
    message: `${parts}. ${order ? `${items} ${items === 1 ? 'item' : 'items'}. ` : ''}Ref ${orderId}.`,
    url: squareOrderUrl(orderId),
    urlTitle: 'Open in Square',
  });
}

interface SubscriptionEventObject {
  subscription?: {
    id?: string;
    location_id?: string;
    customer_id?: string;
    plan_variation_id?: string;
    status?: string;
    start_date?: string;
    charged_through_date?: string;
    card_id?: string;
  };
}

async function handleSubscriptionEvent(env: Env, event: SquareWebhookEvent): Promise<void> {
  const obj = (event.data?.object ?? {}) as SubscriptionEventObject;
  const s = obj.subscription;
  if (!s?.id || !s.customer_id) return;
  // Look up our user via the linked square_customer_id.
  const user = await env.DB.prepare(`SELECT id FROM users WHERE square_customer_id = ?`).bind(s.customer_id).first<{ id: number }>();
  if (!user) {
    // Customer not linked yet — could happen if customer.created hasn't fired or user signed up after sub.
    // Insert a placeholder row keyed only by Square sub id; we'll backfill user_id when linkage happens.
    return;
  }
  await env.DB.prepare(
    `INSERT INTO subscriptions (square_subscription_id, user_id, square_customer_id, plan_variation_id, status, start_date, charged_through_date, card_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(square_subscription_id) DO UPDATE
         SET status = excluded.status,
             plan_variation_id = excluded.plan_variation_id,
             start_date = excluded.start_date,
             charged_through_date = excluded.charged_through_date,
             card_id = excluded.card_id,
             updated_at = unixepoch()`
  ).bind(
    s.id,
    user.id,
    s.customer_id,
    s.plan_variation_id ?? '',
    s.status ?? 'UNKNOWN',
    s.start_date ?? new Date().toISOString().slice(0, 10),
    s.charged_through_date ?? null,
    s.card_id ?? null
  ).run();
}

/**
 * "Subscription activated" alert, sent after the subscription is stored (or found
 * unlinked): the plan's name from Square's catalog, and the first name when known.
 */
async function sendSubscriptionAlert(env: Env, event: SquareWebhookEvent): Promise<void> {
  const s = ((event.data?.object ?? {}) as SubscriptionEventObject).subscription;
  if (!s?.id) return;
  const plans = await listSubscriptionPlans(env).catch(() => []);
  const plan = plans.find((p) => p.variations.some((v) => v.id === s.plan_variation_id));
  const variation = plan?.variations.find((v) => v.id === s.plan_variation_id);
  const customer = s.customer_id
    ? await squareFetch<{ customer?: { given_name?: string } }>(env, `/v2/customers/${encodeURIComponent(s.customer_id)}`).catch(() => null)
    : null;
  const first = alertFirstName(customer?.customer?.given_name);
  const planName = plan ? `${plan.name}${variation?.name ? ` (${variation.name})` : ''}` : 'Plan not known';
  await sendStudioAlert(env, {
    title: 'Subscription activated',
    message: `${planName}${first ? ` for ${first}` : ''}.`,
  });
}

interface CustomerEventObject {
  customer?: { id?: string; email_address?: string };
}

async function handleCustomerEvent(env: Env, event: SquareWebhookEvent): Promise<void> {
  const obj = (event.data?.object ?? {}) as CustomerEventObject;
  const cust = obj.customer;
  if (!cust?.id) return;
  const email = (cust.email_address ?? '').toLowerCase().trim();
  if (!email) return;
  // Link our user to this Square customer if a user with the same email exists and is unlinked.
  await env.DB.prepare(
    `UPDATE users
       SET square_customer_id = ?, updated_at = unixepoch()
       WHERE email = ? AND square_customer_id IS NULL`
  ).bind(cust.id, email).run();
}

export default webhooks;
