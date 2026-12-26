/**
 * Checkout — creates a Square Payment Link for the current cart.
 *
 * Flow:
 *   1. Force-fresh hydrate cart against Square Catalog.
 *   2. If any line unavailable: refuse with 409.
 *   3. Compute idempotency key = sha256(cart_id + cart_version + line_signature + shipping + gift details
 *      + buyer email + ship-to address).
 *   4. SELECT existing checkout_attempts row by idempotency_key; reuse url if status 'created'.
 *   5. Otherwise call Square CreatePaymentLink, insert row, set status.
 *   6. Return payment link URL for redirect.
 *
 * Notes:
 *   - `order.reference_id` and `order.metadata.fothy_attempt_id` link Square events
 *     back to our `checkout_attempts` row (see webhook handling in sub-phase 3).
 *   - `redirect_url` returns to /checkout/return for a UI thank-you page.
 *   - PCI scope: 0 — no card data crosses our Worker.
 */
import { sha256Hex } from './crypto';
import { squareFetch, SquareApiError } from './square';
import { ensureUserHasSquareCustomer } from './customers';
import { freezeAttemptGift, loadCartGift, type GiftDetails } from './cart-gift';
import { orderTax, type OrderTax } from './tax';
import { stateCode } from './us-states';
import type { Cart, Env, HydratedCart } from '../types';

/** What checkout charges for shipping; the bag page and drawer show the standard amount. No free-shipping threshold. */
export const SHIPPING_STANDARD_CENTS = 599;
export const SHIPPING_RUSH_CENTS = 1499;
export function shippingCentsFor(method: string): number {
  return method === 'rush' ? SHIPPING_RUSH_CENTS : SHIPPING_STANDARD_CENTS;
}

export interface CreatePaymentLinkResponse {
  payment_link?: {
    id: string;
    version: number;
    description?: string;
    order_id?: string;
    url: string;
    long_url?: string;
    created_at: string;
  };
  related_resources?: { orders?: Array<{ id: string }> };
  errors?: unknown;
}

export async function buildIdempotencyKey(
  cart: Cart,
  hydrated: HydratedCart,
  shippingMethod?: string,
  gift?: GiftDetails | null,
  buyerEmail?: string,
  buyerAddress?: BuyerAddressInput
): Promise<string> {
  // Stable hash over (cart_id, version, sorted lines incl. live unit price + currency, shipping method,
  // gift, buyer email, every ship-to address field).
  // Including price defends against reusing an old Payment Link if Square's price changed.
  // Including shipping method ensures a fresh payment link when the buyer changes shipping speed.
  // Including the gift details makes a gift edit a new attempt with its own frozen copy and
  // fothy_gift, instead of reusing a link made before the edit. Gift details live in D1, so
  // editing them does not bump cart.version.
  // Including the email and address (#50) makes a corrected street, state or email a new link
  // that carries the new values (and the new state's tax), instead of the first link prefilled
  // with the old ones. The same details again still reuse the link.
  // Hex truncated to 40 chars to fit Square's reference_id constraint.
  const lineSig = hydrated.lines
    .map((l) => `${l.variation_id}:${l.qty}:${l.unit_price_cents}:${l.currency}`)
    .sort()
    .join('|');
  const ship = shippingMethod ? `|s:${shippingMethod}` : '';
  const giftSig = gift
    ? `|g:${JSON.stringify([gift.sender_name, gift.recipient_name, gift.recipient_email, gift.deliver_on, gift.gift_message])}`
    : '';
  const a = buyerAddress;
  const buyerSig = `|b:${JSON.stringify([
    buyerEmail ?? null,
    a?.first_name ?? null,
    a?.last_name ?? null,
    a?.address_line_1 ?? null,
    a?.locality ?? null,
    a?.administrative_district_level_1 ?? null,
    a?.postal_code ?? null,
  ])}`;
  return (await sha256Hex(`${cart.id}|v${cart.version}|${lineSig}${ship}${giftSig}${buyerSig}`)).slice(0, 40);
}

export interface CheckoutResult {
  paymentLinkUrl: string;
  paymentLinkId: string;
  squareOrderId: string | undefined;
  idempotencyKey: string;
  reused: boolean;
}

export type CheckoutErrorField = 'email' | 'address' | 'zip' | 'state' | 'name' | 'phone' | undefined;

export class CheckoutError extends Error {
  constructor(
    public readonly code: 'empty' | 'invalid' | 'square_failure' | 'email_invalid' | 'address_invalid',
    message: string,
    public readonly field: CheckoutErrorField = undefined
  ) {
    super(message);
    this.name = 'CheckoutError';
  }
}

function classifySquareError(err: SquareApiError): { code: CheckoutError['code']; field: CheckoutErrorField; message: string } {
  for (const e of err.errors) {
    if (e.code === 'INVALID_EMAIL_ADDRESS') {
      return { code: 'email_invalid', field: 'email', message: 'That email address was rejected by our payment processor. Please double-check it and try again.' };
    }
    if (e.code === 'INVALID_PHONE_NUMBER') {
      return { code: 'invalid', field: 'phone', message: 'That phone number was rejected. Please check and try again.' };
    }
    if (e.code === 'INVALID_POSTAL_CODE' || e.code === 'INVALID_ZIPCODE') {
      return { code: 'address_invalid', field: 'zip', message: 'That ZIP code looks invalid. Please check it and try again.' };
    }
    if (e.code === 'INVALID_ADDRESS' || (e.field && /address|locality|postal|administrative/.test(e.field))) {
      return { code: 'address_invalid', field: 'address', message: 'We couldn\'t validate that shipping address. Please check the street, city, state, and ZIP.' };
    }
  }
  return { code: 'square_failure', field: undefined, message: PAYMENT_LINK_ERROR };
}

/** The buyer's message when no payment link could be made and there is nothing for them to fix. */
const PAYMENT_LINK_ERROR = 'Something went wrong creating your payment link. Please try again. If it keeps happening, email noreply@fromourhandtoyours.com.';

export interface BuyerAddressInput {
  first_name?: string;
  last_name?: string;
  address_line_1?: string;
  locality?: string;
  administrative_district_level_1?: string;
  postal_code?: string;
}

export interface CheckoutLinkOpts {
  userId?: number;
  redirectPath?: string;
  buyerEmail?: string;
  shippingMethod?: 'standard' | 'rush' | string;
  buyerAddress?: BuyerAddressInput;
}

export async function createCheckoutLink(
  env: Env,
  cart: Cart,
  hydrated: HydratedCart,
  opts: CheckoutLinkOpts = {}
): Promise<CheckoutResult> {
  if (hydrated.lines.length === 0) {
    throw new CheckoutError('empty', 'Your cart is empty.');
  }
  if (hydrated.any_unavailable) {
    throw new CheckoutError('invalid', 'One or more items in your cart are unavailable.');
  }
  if (hydrated.subtotal_cents <= 0) {
    throw new CheckoutError('invalid', 'Invalid total.');
  }

  const shippingMethod = opts.shippingMethod === 'rush' ? 'rush' : 'standard';
  const gift = await loadCartGift(env.DB, cart.id);
  const idempotencyKey = await buildIdempotencyKey(cart, hydrated, shippingMethod, gift, opts.buyerEmail, opts.buyerAddress);
  return createPaymentLink(env, {
    ...opts,
    shippingMethod,
    idempotencyKey,
    gift,
    cartId: cart.id,
    cartVersion: cart.version,
    // fothy_item_id: Square's order lines name only the variation, and the paid thank-you's
    // shipping timing reads the set's Ready to ship switch by item id (src/lib/buyer-emails.ts).
    lineItems: hydrated.lines.map((l) => ({
      catalog_object_id: l.variation_id,
      quantity: String(l.qty),
      ...(l.item_id ? { metadata: { fothy_item_id: l.item_id } } : {}),
    })),
    currency: hydrated.lines[0]?.currency || 'USD',
  });
}

/**
 * The Square Payment Link for one set of line items plus the chosen shipping line,
 * claimed and recorded in checkout_attempts under `idempotencyKey` (steps 4 to 6 above).
 * createCheckoutLink calls it for the shop cart; the style quiz for its plan, with a
 * `quiz:<id>` cartId and one priced line. The tax comes from buyerAddress's state (orderTax,
 * src/lib/tax.ts); with no state or no SQUARE_CT_TAX_ID the attempt fails and no link is made.
 */
export async function createPaymentLink(
  env: Env,
  opts: CheckoutLinkOpts & {
    idempotencyKey: string;
    cartId: string;
    cartVersion: number;
    lineItems: Array<Record<string, unknown>>;
    currency: string;
    /** The bag's gift details: frozen onto this attempt and flagged with fothy_gift. */
    gift?: GiftDetails | null;
  }
): Promise<CheckoutResult> {
  const { idempotencyKey, cartId } = opts;
  const shippingMethod = opts.shippingMethod === 'rush' ? 'rush' : 'standard';
  const shippingCents = shippingCentsFor(shippingMethod);
  const shippingLabel = shippingMethod === 'rush' ? 'Rush Shipping' : 'Standard Shipping';

  // Step 1: short-circuit if we already created a link for this exact cart state.
  const existing = await env.DB.prepare(
    `SELECT payment_link_id, payment_link_url, square_order_id, status, created_at
       FROM checkout_attempts
       WHERE idempotency_key = ?`
  ).bind(idempotencyKey).first<{ payment_link_id: string | null; payment_link_url: string | null; square_order_id: string | null; status: string; created_at: number }>();

  if (existing && existing.status === 'created' && existing.payment_link_url) {
    return {
      paymentLinkUrl: existing.payment_link_url,
      paymentLinkId: existing.payment_link_id ?? '',
      squareOrderId: existing.square_order_id ?? undefined,
      idempotencyKey,
      reused: true,
    };
  }

  // Step 2: atomic claim. Only one concurrent attempt may proceed to call Square.
  // Re-uses INSERT OR IGNORE semantics: rowcount=1 if we won, 0 if another worker did.
  // For retried-after-failure: also allow re-claiming if existing row is 'failed' AND > 60s old (avoids livelock).
  const now = Math.floor(Date.now() / 1000);
  const claim = await env.DB.prepare(
    `INSERT INTO checkout_attempts (idempotency_key, cart_id, cart_version, user_id, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'claiming', ?, ?)
       ON CONFLICT(idempotency_key) DO UPDATE
         SET status = 'claiming',
             cart_version = excluded.cart_version,
             updated_at = excluded.updated_at
         WHERE checkout_attempts.status = 'failed'
            OR (checkout_attempts.status = 'claiming' AND checkout_attempts.updated_at < ? - 60)
       RETURNING idempotency_key`
  ).bind(idempotencyKey, cartId, opts.cartVersion, opts.userId ?? null, now, now, now).first();

  if (!claim) {
    // Another worker is currently creating this link OR a successful row exists we should re-read.
    // Re-read once and short-circuit if 'created'; otherwise tell user to retry.
    const cur = await env.DB.prepare(
      `SELECT payment_link_url FROM checkout_attempts WHERE idempotency_key = ? AND status = 'created' AND payment_link_url IS NOT NULL`
    ).bind(idempotencyKey).first<{ payment_link_url: string }>();
    if (cur?.payment_link_url) {
      return { paymentLinkUrl: cur.payment_link_url, paymentLinkId: '', squareOrderId: undefined, idempotencyKey, reused: true };
    }
    throw new CheckoutError('square_failure', 'Checkout is being processed. Please try again in a moment.');
  }

  let tax: OrderTax;
  try {
    tax = orderTax(env.SQUARE_CT_TAX_ID, opts.buyerAddress?.administrative_district_level_1);
  } catch (err) {
    console.warn('checkout.tax.failed', { attempt_id: idempotencyKey, message: err instanceof Error ? err.message : String(err) });
    await env.DB.prepare(`UPDATE checkout_attempts SET status='failed', updated_at=unixepoch() WHERE idempotency_key = ?`).bind(idempotencyKey).run();
    throw new CheckoutError('square_failure', PAYMENT_LINK_ERROR);
  }
  // The state the tax was decided by, kept with the attempt: a paid order Square ships to a state
  // on the other side of CT gets the studio's "tax may need a correction" email (src/lib/tax-state-email.ts).
  // orderTax threw above for any state stateCode does not read, so this is a code.
  const taxState = stateCode(opts.buyerAddress?.administrative_district_level_1 ?? '');

  // Freeze the gift before Square makes the order, so a paid gift order always has its details.
  if (opts.gift) await freezeAttemptGift(env.DB, idempotencyKey, opts.gift);

  const redirectUrl = `${env.SITE_ORIGIN}${opts.redirectPath ?? '/checkout/return'}`;

  // If buyer is logged in, ensure they have a linked Square customer so order
  // history / object-level auth / verified-purchase reviews all work.
  let customerId: string | null = null;
  if (opts.userId) {
    try {
      customerId = await ensureUserHasSquareCustomer(env, opts.userId);
    } catch (err) {
      // Non-fatal — proceed as a guest order; webhook customer linking will fix it after checkout.
      console.warn('checkout.customer.link.failed', { user_id: opts.userId, message: err instanceof Error ? err.message : String(err) });
    }
  }

  const shippingLineItem = {
    name: shippingLabel,
    quantity: '1',
    base_price_money: { amount: shippingCents, currency: opts.currency },
  };

  const addr = opts.buyerAddress;
  const addressForSquare = addr && addr.address_line_1
    ? {
        ...(addr.first_name ? { first_name: addr.first_name } : {}),
        ...(addr.last_name ? { last_name: addr.last_name } : {}),
        address_line_1: addr.address_line_1,
        ...(addr.locality ? { locality: addr.locality } : {}),
        ...(addr.administrative_district_level_1 ? { administrative_district_level_1: addr.administrative_district_level_1 } : {}),
        ...(addr.postal_code ? { postal_code: addr.postal_code } : {}),
        country: 'US',
      }
    : undefined;

  const prePopulated: Record<string, unknown> = {};
  if (opts.buyerEmail) prePopulated.buyer_email = opts.buyerEmail;
  if (addressForSquare) prePopulated.buyer_address = addressForSquare;

  const body: Record<string, unknown> = {
    order: {
      location_id: env.SQUARE_LOCATION_ID,
      reference_id: idempotencyKey,
      ...(customerId ? { customer_id: customerId } : {}),
      line_items: [...opts.lineItems, shippingLineItem],
      metadata: {
        fothy_cart_id: cartId,
        fothy_attempt_id: idempotencyKey,
        fothy_shipping_method: shippingMethod,
        ...(opts.userId ? { fothy_user_id: String(opts.userId) } : {}),
        // Only the flag: the recipient's name and email stay in D1 (checkout_attempt_gifts).
        ...(opts.gift ? { fothy_gift: '1' } : {}),
      },
      ...tax,
    },
    checkout_options: {
      redirect_url: redirectUrl,
      // Always true, even when our page took an address: pre_populated_data.buyer_address
      // only prefills Square's address form, so with the form off the order has no
      // shipping address (fulfillment DIGITAL, no recipient) and the set cannot ship.
      ask_for_shipping_address: true,
      allow_tipping: false,
      enable_coupon: true,
      enable_loyalty: false,
    },
    ...(Object.keys(prePopulated).length ? { pre_populated_data: prePopulated } : {}),
  };

  let resp: CreatePaymentLinkResponse;
  try {
    resp = await squareFetch<CreatePaymentLinkResponse>(env, '/v2/online-checkout/payment-links', {
      method: 'POST',
      body,
      idempotencyKey,
    });
  } catch (err) {
    await env.DB.prepare(`UPDATE checkout_attempts SET status='failed', updated_at=unixepoch() WHERE idempotency_key = ?`).bind(idempotencyKey).run();
    if (err instanceof SquareApiError) {
      const cls = classifySquareError(err);
      throw new CheckoutError(cls.code, cls.message, cls.field);
    }
    throw new CheckoutError('square_failure', err instanceof Error ? err.message : String(err));
  }

  const link = resp.payment_link;
  if (!link?.url) {
    await env.DB.prepare(`UPDATE checkout_attempts SET status='failed', updated_at=unixepoch() WHERE idempotency_key = ?`).bind(idempotencyKey).run();
    throw new CheckoutError('square_failure', 'Square did not return a payment link.');
  }

  await env.DB.prepare(
    `UPDATE checkout_attempts
       SET status='created', payment_link_id=?, payment_link_url=?, square_order_id=?, tax_state=?, updated_at=unixepoch()
       WHERE idempotency_key = ?`
  ).bind(link.id, link.url, link.order_id ?? null, taxState, idempotencyKey).run();

  return {
    paymentLinkUrl: link.url,
    paymentLinkId: link.id,
    squareOrderId: link.order_id,
    idempotencyKey,
    reused: false,
  };
}
