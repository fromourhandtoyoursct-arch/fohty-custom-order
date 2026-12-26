import { Hono } from 'hono';
import { html } from 'hono/html';
import { getCookie } from 'hono/cookie';
import { Layout } from '../views/layout';
import { hydrateCartForCheckout, hydrateCartForDisplay, loadCart, openCartId } from '../lib/cart';
import { createCheckoutLink, CheckoutError, SHIPPING_RUSH_CENTS, SHIPPING_STANDARD_CENTS } from '../lib/checkout';
import { captureCartEmail } from '../lib/abandoned-cart';
import { csrfToken } from '../lib/csrf';
import { loadCartGift, type GiftDetails } from '../lib/cart-gift';
import { longDate } from '../lib/buyer-emails';
import { formatMoneyCents } from '../lib/money';
import { STATE_ERROR, stateCode } from '../lib/us-states';
import { stateLookupTag } from '../views/us-states';
import type { Env, HonoVars } from '../types';

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

function shippingLabelFor(method: string): string {
  return method === 'rush' ? 'Rush Shipping' : 'Standard Shipping';
}

function errorMessageFor(code: string): string | null {
  switch (code) {
    case 'email_invalid':
      return "That email address wasn't accepted. Please double-check it. Square needs a real, deliverable address (no @example.com).";
    case 'address_invalid':
      return "We couldn't validate your shipping address. Please check the street, city, state, and ZIP and try again.";
    case 'state_invalid':
      return STATE_ERROR;
    case 'invalid':
      return 'Some of the details you entered look invalid. Please review them and try again.';
    case 'square_failure':
      return "We hit a snag creating your payment link. Please try again. If it keeps happening, email noreply@fromourhandtoyours.com.";
    default:
      return null;
  }
}

const checkout = new Hono<{ Bindings: Env; Variables: HonoVars }>();

/** GET /checkout: Guest / Sign-in chooser, then order review */
checkout.get('/', async (c) => {
  const cartId = await openCartId(c, 'read');
  const cart = await loadCart(c.env, cartId);
  if (cart.items.length === 0) return c.redirect('/cart', 303);
  const hydrated = await hydrateCartForDisplay(c.env, cart, { waitUntil: c.executionCtx.waitUntil.bind(c.executionCtx) });
  const signedIn = !!c.get('user_id');
  const mode = String(c.req.query('mode') ?? '');
  const token = csrfToken(c);
  const shippingCents = SHIPPING_STANDARD_CENTS;
  const totalCents = hydrated.subtotal_cents + shippingCents;
  const gift = await loadCartGift(c.env.DB, cartId);

  // Default: chooser screen
  if (mode !== 'guest' && mode !== 'signin') {
    return c.html(
      Layout({
        c,
        title: 'Checkout',
        children: html`
          <section style="padding-bottom: 64px;">
            <div class="wrap">
              <div class="pagehead">
                <span class="eyebrow">Checkout</span>
                <h1>How would you like to check out?</h1>
              </div>
              <div class="co-grid">
                <div class="co-main">
                  <div class="co-mode-grid">
                    <a class="co-mode-card" href="/checkout?mode=guest">
                      <span class="eyebrow">Fastest</span>
                      <h3>Guest checkout</h3>
                      <p>Just an email and address. We'll send tracking. No password to remember.</p>
                      <span class="co-mode-link">Continue as guest →</span>
                    </a>
                    ${signedIn
                      ? html`<a class="co-mode-card" href="/checkout?mode=signin">
                          <span class="eyebrow">Saves your details</span>
                          <h3>Use your account</h3>
                          <p>Pre-fill shipping from your account. Required if you're subscribing.</p>
                          <span class="co-mode-link">Continue →</span>
                        </a>`
                      : html`<a class="co-mode-card" href="/login?return_to=/checkout?mode=signin">
                          <span class="eyebrow">Saves your details</span>
                          <h3>Sign in</h3>
                          <p>Magic link: we'll email you a one-tap login. Required if you're subscribing.</p>
                          <span class="co-mode-link">Sign in →</span>
                        </a>`}
                    <p class="script-note co-mode-note">Subscription items in your bag will require an account. We'll prompt you if needed.</p>
                  </div>
                </div>
                ${renderSidebar(hydrated, shippingCents, totalCents, gift)}
              </div>
            </div>
          </section>`,
      })
    );
  }

  // If signed-in user picked "Use your account", short-circuit to payment review.
  if (mode === 'signin' && signedIn) {
    return c.html(
      Layout({
        c,
        title: 'Review your order',
        children: html`
          <section style="padding-bottom: 64px;">
            <div class="wrap">
              <div class="pagehead">
                <span class="eyebrow">Checkout · Signed in</span>
                <h1>One last step.</h1>
              </div>
              <div class="co-grid">
                <div class="co-main">
                  <a class="btn-link co-back" href="/checkout">← Change</a>
                  <div class="co-review">
                    <span class="eyebrow">Payment</span>
                    <h2 class="co-review-head">Ready to pay?</h2>
                    <div class="co-review-box">
                      <p>You'll complete shipping &amp; payment on our secure Square page. We never see your card number, promise.</p>
                      <form method="post" action="/checkout">
                        <input type="hidden" name="_csrf" value="${token}">
                        <input type="hidden" name="mode" value="signin">
                        <button type="submit" class="btn btn-primary btn-lg btn-block" ${hydrated.any_unavailable ? 'disabled aria-disabled="true"' : ''}>Pay ${formatMoneyCents(totalCents)} on Square →</button>
                      </form>
                    </div>
                  </div>
                </div>
                ${renderSidebar(hydrated, shippingCents, totalCents, gift)}
              </div>
            </div>
          </section>`,
      })
    );
  }

  // Guest 4-step flow: Contact → Address → Shipping → Payment
  if (mode === 'guest') {
    const errorCode = String(c.req.query('error') ?? '');
    const errorField = String(c.req.query('field') ?? '');
    const errorMsg = errorMessageFor(errorCode);
    const initialStep = errorCode === 'email_invalid'
      ? 1
      : (errorCode === 'address_invalid' || errorCode === 'state_invalid' ? 2 : 1);
    return c.html(
      Layout({
        c,
        title: 'Checkout · Guest',
        children: html`
          <section style="padding-bottom: 64px;">
            <div class="wrap">
              <div class="pagehead">
                <span class="eyebrow">Checkout · Guest</span>
                <h1>Where should we send it?</h1>
              </div>
              ${errorMsg
                ? html`<div class="co-error-banner" role="alert" data-co-error-banner data-error-field="${errorField}" data-initial-step="${initialStep}">
                    <strong>We couldn't continue.</strong> ${errorMsg}
                  </div>`
                : ''}
              <div class="co-grid">
                <div class="co-main">
                  <div class="co-step-nav">
                    <a class="btn-link co-back" href="/checkout">← Change</a>
                    <div class="co-step-labels">
                      <span class="co-step-label on" data-step-label="1">1 · Contact</span>
                      <span class="co-step-label" data-step-label="2">2 · Address</span>
                      <span class="co-step-label" data-step-label="3">3 · Shipping</span>
                      <span class="co-step-label" data-step-label="4">4 · Payment</span>
                    </div>
                  </div>

                  <form class="co-guest-form" method="post" action="/checkout">
                    <input type="hidden" name="_csrf" value="${token}">
                    <input type="hidden" name="mode" value="guest">
                    <input type="hidden" name="shipping_method" value="standard" data-ship-method-input>

                    <section class="co-step-pane on" data-step-pane="1">
                      <span class="eyebrow">Guest checkout</span>
                      <h2 class="co-review-head">What's your email?</h2>
                      <p class="co-signin-link">Already have an account? <a href="/login?return_to=%2Fcheckout%3Fmode%3Dsignin">Sign in</a></p>
                      <div class="fld"><label for="co-email">Email</label>
                        <input id="co-email" name="email" type="email" required maxlength="200" placeholder="you@there.com" aria-describedby="co-email-err">
                        <p class="co-inline-error" id="co-email-err" hidden>Please enter a valid email address.</p>
                      </div>
                      <label class="co-checkbox">
                        <input type="checkbox" name="newsletter_opt_in" value="1" checked>
                        <span>Send me a note when new sets arrive.</span>
                      </label>
                      <div class="co-step-nav-row">
                        <span></span>
                        <button type="button" class="btn btn-primary" data-step-next="2">Continue to address</button>
                      </div>
                    </section>

                    <section class="co-step-pane" data-step-pane="2" hidden>
                      <span class="eyebrow">Where to send it</span>
                      <h2 class="co-review-head">Shipping address</h2>
                      <div class="fld-row">
                        <div class="fld"><label for="co-first">First name</label><input id="co-first" name="first_name" required maxlength="80" aria-describedby="co-first-err">
                          <p class="co-inline-error" id="co-first-err" hidden>Please enter your first name.</p></div>
                        <div class="fld"><label for="co-last">Last name</label><input id="co-last" name="last_name" required maxlength="80" aria-describedby="co-last-err">
                          <p class="co-inline-error" id="co-last-err" hidden>Please enter your last name.</p></div>
                      </div>
                      <div class="fld"><label for="co-addr">Address</label><input id="co-addr" name="address" required maxlength="200" aria-describedby="co-addr-err">
                        <p class="co-inline-error" id="co-addr-err" hidden>Please enter your street address.</p></div>
                      <div class="fld-row fld-row-city">
                        <div class="fld"><label for="co-city">City</label><input id="co-city" name="city" required maxlength="80" aria-describedby="co-city-err">
                          <p class="co-inline-error" id="co-city-err" hidden>Please enter your city.</p></div>
                        <div class="fld"><label for="co-state">State</label><input id="co-state" name="state" required maxlength="40" autocapitalize="characters" placeholder="CA" aria-describedby="co-state-err">
                          <p class="co-inline-error" id="co-state-err" hidden>${STATE_ERROR}</p></div>
                        <div class="fld"><label for="co-zip">ZIP</label><input id="co-zip" name="zip" required maxlength="12" aria-describedby="co-zip-err">
                          <p class="co-inline-error" id="co-zip-err" hidden>Please enter your ZIP code.</p></div>
                      </div>
                      <p class="co-hint" style="color:var(--ink-2);">We'll confirm details on the Square checkout page.</p>
                      <div class="co-step-nav-row">
                        <button type="button" class="btn btn-secondary" data-step-prev="1">Back</button>
                        <button type="button" class="btn btn-primary" data-step-next="3">Continue to shipping</button>
                      </div>
                    </section>

                    <section class="co-step-pane" data-step-pane="3" hidden>
                      <span class="eyebrow">Shipping method</span>
                      <h2 class="co-review-head">How fast do you want it?</h2>
                      <div class="co-ship-grid">
                        <div class="co-ship-card on" data-ship-choose="standard" data-ship-cents="${SHIPPING_STANDARD_CENTS}" tabindex="0" role="button" aria-pressed="true">
                          <h4>Standard Shipping</h4>
                          <p class="co-ship-price">${formatMoneyCents(SHIPPING_STANDARD_CENTS)}</p>
                          <p class="co-ship-desc">Delivered in 3 to 7 business days.</p>
                        </div>
                        <div class="co-ship-card" data-ship-choose="rush" data-ship-cents="${SHIPPING_RUSH_CENTS}" tabindex="0" role="button" aria-pressed="false">
                          <h4>Rush Shipping</h4>
                          <p class="co-ship-price">${formatMoneyCents(SHIPPING_RUSH_CENTS)}</p>
                          <p class="co-ship-desc">Ships next business day, priority delivery.</p>
                        </div>
                      </div>
                      <div class="co-step-nav-row">
                        <button type="button" class="btn btn-secondary" data-step-prev="2">Back</button>
                        <button type="button" class="btn btn-primary" data-step-next="4">Continue to payment</button>
                      </div>
                    </section>

                    <section class="co-step-pane" data-step-pane="4" hidden>
                      <span class="eyebrow">Payment</span>
                      <h2 class="co-review-head">One last step.</h2>
                      <div class="co-review-box">
                        <p>You'll complete payment on our secure Square page. We never see your card number, promise.</p>
                        <button type="submit" class="btn btn-primary btn-lg btn-block" data-pay-btn data-base-total="${hydrated.subtotal_cents}" ${hydrated.any_unavailable ? 'disabled aria-disabled="true"' : ''}>Pay ${formatMoneyCents(totalCents)} on Square →</button>
                      </div>
                      <div class="co-step-nav-row" style="margin-top:12px;">
                        <button type="button" class="btn btn-ghost btn-sm" data-step-prev="3">Back</button>
                      </div>
                    </section>
                  </form>

                  ${hydrated.any_unavailable
                    ? html`<p class="cart-side-warning" style="margin-top:12px;">Some items in your bag are unavailable. <a href="/cart">Review your bag</a> before continuing.</p>`
                    : ''}
                </div>
                ${renderSidebar(hydrated, shippingCents, totalCents, gift)}
              </div>
            </div>

            ${stateLookupTag()}
            <script src="/js/checkout.js" defer></script>
          </section>`,
      })
    );
  }

  // Sign-in mode: inline magic-link form on the page
  return c.html(
    Layout({
      c,
      title: 'Checkout · Sign in',
      children: html`
        <section style="padding-bottom: 64px;">
          <div class="wrap">
            <div class="pagehead">
              <span class="eyebrow">Checkout · Sign in</span>
              <h1>Magic link, no password.</h1>
            </div>
            <div class="co-grid">
              <div class="co-main">
                <a class="btn-link co-back" href="/checkout">← Change</a>
                <div class="co-signin-box">
                  <form method="post" action="/login" class="co-signin-form">
                    <input type="hidden" name="_csrf" value="${token}">
                    <input type="hidden" name="return_to" value="/checkout?mode=signin">
                    <div class="fld"><label for="co-signin-email">Email</label>
                      <input id="co-signin-email" name="email" type="email" required maxlength="200" placeholder="you@there.com">
                    </div>
                    <button type="submit" class="btn btn-primary btn-lg">Send me a link</button>
                  </form>
                  <p class="script-note" style="margin-top:18px;font-size:14px;">Or <a class="btn-link" href="/checkout?mode=guest">continue as guest</a>. Same checkout, less typing.</p>
                </div>
              </div>
              ${renderSidebar(hydrated, shippingCents, totalCents, gift)}
            </div>
          </div>
        </section>`,
    })
  );
});

function renderSidebar(hydrated: { lines: Array<{ image_url?: string | null; item_name: string; variation_name?: string | null; qty: number; line_subtotal_cents: number }>; subtotal_cents: number }, shippingCents: number, totalCents: number, gift: GiftDetails | null) {
  return html`<aside class="co-side">
    <h3 class="co-side-head">Your order</h3>
    ${gift
      ? html`<div class="co-side-row co-side-row-muted" data-gift-summary><span>Gift for ${gift.recipient_name}. ${gift.deliver_on ? `Gift email on ${longDate(gift.deliver_on)}.` : 'Gift email right after payment.'}</span><a class="btn-link" href="/cart#cart-gift">Change</a></div>`
      : ''}
    ${hydrated.lines.map(
      (l) => html`<div class="co-side-line">
        <div class="co-side-img">
          ${l.image_url ? html`<img src="${l.image_url}" alt="" width="64" height="80" loading="lazy">` : html`<div class="co-side-ph"></div>`}
        </div>
        <div class="co-side-info">
          <div class="co-side-name">${l.item_name}</div>
          <div class="co-side-meta">${l.variation_name ? `${l.variation_name} · ` : ''}×${l.qty}</div>
        </div>
        <div class="co-side-price">${formatMoneyCents(l.line_subtotal_cents)}</div>
      </div>`
    )}
    <div class="co-side-row co-side-row-muted"><span>Subtotal</span><span data-side-subtotal="${hydrated.subtotal_cents}">${formatMoneyCents(hydrated.subtotal_cents)}</span></div>
    <div class="co-side-row co-side-row-muted"><span>Shipping</span><span data-side-shipping>${formatMoneyCents(shippingCents)}</span></div>
    <div class="co-side-row co-side-row-muted"><span>Tax</span><span>Calculated at checkout</span></div>
    <div class="co-side-total"><span>Total</span><span data-side-total>${formatMoneyCents(totalCents)}</span></div>
  </aside>`;
}

/** POST /checkout: creates Square Payment Link, 303→Square */
checkout.post('/', async (c) => {
  const cartId = await openCartId(c, 'read');
  const cart = await loadCart(c.env, cartId);
  if (cart.items.length === 0) {
    return c.redirect('/cart', 303);
  }
  const hydrated = await hydrateCartForCheckout(c.env, cart);
  if (hydrated.any_unavailable) {
    return c.redirect('/cart?error=unavailable', 303);
  }
  if (hydrated.lines.length === 0 || hydrated.subtotal_cents <= 0) {
    return c.redirect('/cart?error=invalid', 303);
  }

  // Read email from the multi-step guest form if present; capture for abandoned cart.
  const form = await c.req.parseBody().catch(() => ({}));
  const submittedEmail = String((form as any).email ?? '').trim().toLowerCase();
  const optIn = String((form as any).newsletter_opt_in ?? '') === '1';
  let buyerEmail = EMAIL_RE.test(submittedEmail) ? submittedEmail : undefined;
  // Signed-in checkouts don't include an email field: look it up so the order-confirmation
  // webhook has somewhere to send the receipt.
  const userId = c.get('user_id');
  if (!buyerEmail && userId) {
    const u = await c.env.DB.prepare(`SELECT email FROM users WHERE id = ?`).bind(userId).first<{ email: string }>().catch(() => null);
    if (u?.email && EMAIL_RE.test(u.email)) buyerEmail = u.email.toLowerCase();
  }
  const shippingMethod = String((form as any).shipping_method ?? '').trim() === 'rush' ? 'rush' : 'standard';
  // A code or full name; null for anything else, refused below so Square never gets a wrong state.
  const state = stateCode(String((form as any).state ?? ''));
  const buyerAddress = {
    first_name: String((form as any).first_name ?? '').trim().slice(0, 80),
    last_name: String((form as any).last_name ?? '').trim().slice(0, 80),
    address_line_1: String((form as any).address ?? '').trim().slice(0, 200),
    locality: String((form as any).city ?? '').trim().slice(0, 80),
    administrative_district_level_1: state ?? '',
    postal_code: String((form as any).zip ?? '').trim().slice(0, 12),
  };

  if (buyerEmail) {
    c.executionCtx.waitUntil(captureCartEmail(c.env, cartId, buyerEmail, optIn).catch(() => undefined));
  }
  if (buyerAddress.address_line_1 && !state) {
    const params = new URLSearchParams({ mode: String((form as any).mode ?? 'guest'), error: 'state_invalid', field: 'state' });
    return c.redirect(`/checkout?${params.toString()}`, 303);
  }

  try {
    const result = await createCheckoutLink(c.env, cart, hydrated, {
      userId,
      buyerEmail,
      shippingMethod,
      buyerAddress: buyerAddress.address_line_1 ? buyerAddress : undefined,
    });
    return c.redirect(result.paymentLinkUrl, 303);
  } catch (err) {
    if (err instanceof CheckoutError) {
      console.warn('checkout.failed', { code: err.code, message: err.message, field: err.field });
      const mode = String((form as any).mode ?? 'guest');
      // Validation-style errors: send the buyer back to the right step on the checkout page.
      if (err.code === 'email_invalid' || err.code === 'address_invalid' || err.code === 'invalid') {
        const params = new URLSearchParams({ mode, error: err.code });
        if (err.field) params.set('field', err.field);
        return c.redirect(`/checkout?${params.toString()}`, 303);
      }
      // Genuine Square outage: keep buyer on checkout, show retry banner.
      if (err.code === 'square_failure') {
        return c.redirect(`/checkout?mode=${encodeURIComponent(mode)}&error=square_failure`, 303);
      }
      // empty / invalid cart conditions: back to cart.
      return c.redirect(`/cart?error=${encodeURIComponent(err.code)}`, 303);
    }
    throw err;
  }
});

/** GET /checkout/return: UI thank-you ONLY. Order completion owned by webhooks. */
checkout.get('/return', async (c) => {
  const orderId = c.req.query('orderId') || c.req.query('order_id') || null;
  const cartCookie = getCookie(c, '__Host-cart');

  let status: 'pending' | 'created' | 'completed' | 'failed' | 'unknown' = 'pending';
  if (orderId && cartCookie) {
    const row = await c.env.DB.prepare(
      `SELECT status FROM checkout_attempts WHERE square_order_id = ? AND cart_id = ? LIMIT 1`
    ).bind(orderId, cartCookie).first<{ status: string }>();
    if (!row) {
      status = 'unknown';
    } else if (row.status === 'completed') status = 'completed';
    else if (row.status === 'failed') status = 'failed';
    else if (row.status === 'created') status = 'created';
  } else {
    status = 'unknown';
  }

  return c.html(
    Layout({
      c,
      title: 'Thank you',
      children: html`
        <section class="section-y">
          <div class="wrap" style="max-width: 640px; text-align: center;">
            <span class="eyebrow">Order received</span>
            <h1 style="margin: 12px 0 16px; font-family: var(--font-display); font-size: clamp(36px, 5vw, 56px);">Thank you!</h1>
            <p class="serif-italic" style="color: var(--ink-2); margin-bottom: 32px;">Your payment is being processed.</p>
            <div class="checkout-status checkout-status-${status}" style="text-align: left;">
              ${status === 'completed'
                ? html`<p>Your order has been confirmed. A receipt will arrive in your inbox shortly.</p>`
                : status === 'unknown'
                  ? html`<p>If you just paid, your order is being processed. You'll receive an email confirmation shortly.</p>`
                  : html`<p>We'll send a confirmation email as soon as your payment clears (usually within a minute).</p>`}
              ${orderId && status !== 'unknown' ? html`<p class="checkout-order-ref">Order reference: <code>${orderId}</code></p>` : ''}
            </div>
            <div class="checkout-actions" style="justify-content: center; margin-top: 24px;">
              <a class="btn btn-primary" href="/catalog">Keep shopping</a>
              <a class="btn btn-secondary" href="/account/orders">View orders</a>
            </div>
          </div>
        </section>`,
    })
  );
});

export default checkout;
