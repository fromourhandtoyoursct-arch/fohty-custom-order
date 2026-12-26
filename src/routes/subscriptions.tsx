import { Hono } from 'hono';
import { html } from 'hono/html';
import { Layout } from '../views/layout';
import { csrfToken } from '../lib/csrf';
import { consultationLine } from '../lib/consultation';
import { listSubscriptionPlans } from '../lib/subscriptions';
import { squareFetch } from '../lib/square';
import { ensureUserHasSquareCustomer } from '../lib/customers';
import { sha256Hex } from '../lib/crypto';
import { formatMoneyCents } from '../lib/money';
import { shippingTiming, STANDARD_DELIVERY, SUBSCRIPTIONS_SHIPPING_NOTE } from '../lib/shipping-timing';
import { INVALID_EMAIL, sendEmail } from '../lib/email';
import { alertFirstName, sendStudioAlert } from '../lib/alerts';
import { saveContactMessage } from '../lib/contact-messages';
import { recordGiftPurchase } from '../lib/gift-purchases';
import { consume } from '../lib/rate-limit';
import { turnstileWidget, verifyTurnstile } from '../lib/turnstile';
import { requireAuth } from '../middleware/auth';
import type { Env, HonoVars } from '../types';

const subs = new Hono<{ Bindings: Env; Variables: HonoVars }>();

/** Shown when the contact form's Turnstile check fails (server banner and client guard). */
const CONTACT_BOT_CHECK = 'We could not confirm this came from a person. Please complete the security check, then send again.';

/** Shown when the contact form's email, or a gift buyer's email, fails EMAIL_RE (src/lib/email.ts). */
export { INVALID_EMAIL };

/** The email check shared by the contact form and both gift forms (buyer and recipient). */
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function step(n: string, title: string, desc: string) {
  return html`<div class="subs-step">
    <div class="subs-step-num">${n}</div>
    <div class="subs-step-title">${title}</div>
    <div class="subs-step-desc">${desc}</div>
  </div>`;
}

function applyStep(n: string, title: string, body: string) {
  return html`<details class="subs-apply-step">
    <summary class="subs-apply-head">
      <span class="subs-apply-num">${n}</span>
      <span class="subs-apply-title">${title}</span>
      <span class="subs-apply-toggle" aria-hidden="true">+</span>
    </summary>
    <div class="subs-apply-body"><p>${body}</p></div>
  </details>`;
}

const check = html`<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="#96c8aa" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8.5l3 3 7-7"></path></svg>`;

subs.get('/', async (c) => {
  const token = csrfToken(c);
  const contactState = String(c.req.query('contact') ?? '').trim().slice(0, 20);
  const contactBanner = contactBannerFor(contactState);

  return c.html(
    Layout({
      c,
      title: 'Monthly Press-On Nail Subscription',
      description: 'A new handcrafted press-on nail set in your mailbox every month. Choose a 3 or 6 month plan, from $36 a set.',
      children: html`
        <section class="subs-section">
          <div class="wrap">
            <h2 class="subs-section-head">How It Works</h2>
            <div class="subs-steps">
              ${step('1', 'Pick your plan', 'Choose Classic for simple designs or Luxe for premium nail art.')}
              ${step('2', 'Choose your experience', 'Pick your own designs or let our nail tech curate sets based on your style.')}
              ${step('3', 'We make it by hand', 'Your set is handcrafted by a licensed nail technician, just for you.')}
              ${step('4', 'Fresh nails at your door', 'A new set delivered every month. Wear, remove, repeat.')}
            </div>
          </div>
        </section>

        <section class="subs-section subs-pricing">
          <div class="wrap">
            <h1 class="subs-pricing-head">A new set in your mailbox, every month.</h1>
            <p class="subs-pricing-sub">Choose your commitment length. The longer you commit, the more you save.</p>

            <div class="subs-toggle" role="tablist" aria-label="Commitment length">
              <button type="button" class="subs-toggle-btn on" data-commit="3" role="tab" aria-selected="true">3 Months</button>
              <button type="button" class="subs-toggle-btn" data-commit="6" role="tab" aria-selected="false">6 Months <span class="subs-toggle-save">(Save More)</span></button>
            </div>

            <div class="subs-cards">
              ${pricingCard('classic', 'Classic', 'Solid colors, French tips, ombre, line art, and simple designs.', [
                '1 handcrafted set per month',
                '24 nails, all sizes XS to XL',
                'Reusable, salon-quality',
                'Prep kit included',
              ], { p3: 40, t3: 120, p6: 36, t6: 216 }, false)}
              ${pricingCard('luxe', 'Luxe', 'Nail art, crystals, charms, foil, glitter, and multi-technique sets.', [
                'Everything in Classic, plus',
                'Premium materials and techniques',
                'Priority custom requests',
                'Prep kit included',
              ], { p3: 50, t3: 150, p6: 45, t6: 270 }, true)}
            </div>
          </div>
        </section>

        <section class="subs-paths" id="choose-experience">
          <div class="wrap">
            <h2 class="subs-paths-head">Choose your experience.</h2>
            <p class="subs-paths-sub">Two ways to get your unique set. Pick the path that fits you.</p>
            <div class="subs-paths-grid">
              <a class="subs-path-card" data-subs-path="hands-on" href="/custom-order">
                <span class="subs-path-eyebrow">Your design</span>
                <h3 class="subs-path-title">I Know What I Want</h3>
                <p class="subs-path-desc">Tell us exactly what to make and request a quote. Pick your shape, length, palette, and design, and we'll reply with a price. No payment is taken until then.</p>
                <span class="subs-path-link">Request a quote →</span>
              </a>
              <a class="subs-path-card" data-subs-path="hands-off" href="/style-quiz">
                <span class="subs-path-eyebrow">Our pick</span>
                <h3 class="subs-path-title">Nail Tech's Pick</h3>
                <p class="subs-path-desc">Take the style quiz and our licensed nail tech curates a set just for you.</p>
                <span class="subs-path-link">Take the quiz →</span>
              </a>
            </div>
          </div>
        </section>

        <script src="/js/subscriptions.js" defer></script>

        <section class="subs-gift" id="gift">
          <div class="wrap" style="max-width: 920px;">
            <h2 class="subs-gift-head">Give the Gift of Great Nails</h2>
            <p class="subs-gift-sub">Know someone who deserves a little something special? Gift a single set or a full subscription. We'll send a branded digital gift card on the date you choose.</p>
            ${giftBannerFor(String(c.req.query('gift') ?? '').trim().slice(0, 20))}
            <div class="subs-gift-cards">
              ${renderGiftCard('set', token)}
              ${renderGiftCard('subscription', token)}
            </div>

          </div>
        </section>

        <section class="subs-info-block">
          <div class="wrap">

            <div class="subs-info" id="how-to-apply">
              <h2 class="subs-info-head">How to Apply Our Press-Ons</h2>
              <p class="subs-info-lead">4 steps to a salon-worthy look, no appointment needed.</p>
              <div class="subs-apply">
                ${applyStep('1', 'Start With Clean, Dry Nails', 'Wash your hands and dry thoroughly. Gently push back your cuticles, then lightly buff the surface of each natural nail to remove shine. Wipe each nail with the alcohol pad from your prep kit (included with every order) so the surface is clean, dry, and oil-free before you begin.')}
                ${applyStep('2', 'Size & Place', "Hold each press-on against your natural nail before applying. The correct size covers your entire nail bed without overlapping the skin. Once you've matched all ten, apply a thin line of nail glue (or peel an adhesive tab and press it on) and place the press-on right at the cuticle line. Press firmly for at least 30 seconds.")}
                ${applyStep('3', 'Smooth & Secure', 'Press from the center of the nail outward to push out any air bubbles. Hold each nail in place for the full 30 seconds before moving on. Once all ten are applied, avoid water for at least one hour so the adhesive can fully cure.')}
                ${applyStep('4', 'Style & Go', "You're ready to go. To extend wear, dry your hands well after washing, wear gloves for cleaning, and apply cuticle oil daily around (not under) the press-on. With glue, expect 4+ weeks of wear; with adhesive tabs, around 2 weeks.")}
              </div>
              <p class="subs-info-note">A free prep kit (file, cuticle pusher, alcohol pad, adhesive tabs) ships with every order so you have everything you need to apply your nails like a pro.</p>
              ${consultationLine(c.env, 'subs-info-note')}
            </div>

            <div class="subs-info" id="shipping">
              <h2 class="subs-info-head">Shipping</h2>
              <div class="subs-info-grid">
                <div class="subs-info-card subs-info-card-static">
                  <h4>Standard Shipping</h4>
                  <p class="subs-info-price">$5.99</p>
                  <p>${STANDARD_DELIVERY}</p>
                </div>
                <div class="subs-info-card subs-info-card-static">
                  <h4>Rush Shipping</h4>
                  <p class="subs-info-price">$14.99</p>
                  <p>${shippingTiming(true).rush}</p>
                </div>
              </div>
              <p class="subs-info-note">${SUBSCRIPTIONS_SHIPPING_NOTE} Custom orders ship within 3 to 5 business days. All orders receive tracking information via email once shipped. You'll choose your shipping speed at checkout.</p>
            </div>

            <div class="subs-info" id="returns">
              <h2 class="subs-info-head">Returns</h2>
              <p class="subs-info-lead">We want you to love your nails.</p>
              <ul class="subs-info-list">
                <li>Unopened, unused sets may be returned within 14 days of delivery. Return shipping is at the customer's expense.</li>
                <li>Custom orders and Nail Tech's Pick subscription sets are final sale and cannot be returned.</li>
                <li>If a set arrives damaged or defective, contact us with photos and we will send a replacement at no cost.</li>
                <li>All subscription changes or cancellations must be made before your next billing cycle.</li>
                <li>If you have any concerns about your order, please contact us right away and we will be happy to work something out.</li>
              </ul>
            </div>

            <div class="subs-info" id="contact">
              <h2 class="subs-info-head">Contact</h2>
              <p class="subs-info-lead">Have a question? Send us a message and we'll be in touch soon.</p>
              ${contactBanner}
              <form class="subs-contact-form" method="post" action="/subscriptions/contact">
                <input type="hidden" name="_csrf" value="${token}">
                <label class="subs-contact-field">
                  <span class="subs-contact-label">Name</span>
                  <input type="text" name="name" required maxlength="120" autocomplete="name">
                </label>
                <label class="subs-contact-field">
                  <span class="subs-contact-label">Email</span>
                  <input type="email" name="email" required maxlength="200" autocomplete="email">
                </label>
                <label class="subs-contact-field">
                  <span class="subs-contact-label">Message</span>
                  <textarea name="message" required rows="5" maxlength="3000"></textarea>
                </label>
                ${turnstileWidget(c.env.TURNSTILE_SITE_KEY)}
                <p class="subs-contact-banner subs-contact-banner-err" data-turnstile-error hidden>${CONTACT_BOT_CHECK}</p>
                <button type="submit" class="subs-contact-submit">Send Message</button>
              </form>
            </div>

          </div>
        </section>

        <section class="subs-signoff">
          <div class="wrap">
            <p class="subs-signoff-text">With love,<br>From Our Hand To Yours</p>
          </div>
        </section>`,
    })
  );
});

function pricingCard(id: string, name: string, desc: string, perks: string[], price: { p3: number; t3: number; p6: number; t6: number }, featured: boolean) {
  return html`<article class="subs-card${featured ? ' featured' : ''}" data-pricing="${id}">
    ${featured ? html`<span class="subs-badge">Most Popular</span>` : ''}
    <h3 class="subs-plan-name">${name}</h3>
    <p class="subs-plan-desc">${desc}</p>
    <div class="subs-price-stack">
      <div class="subs-price-tier" data-price-3>
        <div class="subs-price-row">
          <span class="subs-price">$${price.p3}</span>
          <span class="subs-price-unit">/set</span>
        </div>
        <div class="subs-billed">$${price.t3} billed every 3 months</div>
      </div>
      <div class="subs-price-tier" data-price-6 hidden>
        <div class="subs-price-row">
          <span class="subs-price">$${price.p6}</span>
          <span class="subs-price-unit">/set</span>
        </div>
        <div class="subs-billed">$${price.t6} billed every 6 months</div>
      </div>
    </div>
    <ul class="subs-perks">
      ${perks.map((p) => html`<li>${check}<span>${p}</span></li>`)}
    </ul>
    <a class="subs-cta" data-subs-cta data-plan="${id}" href="#choose-experience">Choose ${name}</a>
  </article>`;
}

function renderGiftCard(kind: 'set' | 'subscription', token: string) {
  const title = kind === 'set' ? 'Gift a Set' : 'Gift a Subscription';
  const desc = kind === 'set'
    ? 'One handcrafted set, their choice of design.'
    : '3 or 6 months of fresh nails delivered monthly.';
  const priceLabel = kind === 'set' ? 'From $40' : 'From $120';

  return html`<div class="subs-gift-card" data-gift-card="${kind}">
    <div class="subs-gift-card-trigger" data-gift-toggle>
      <h4>${title}</h4>
      <p>${desc}</p>
      <span class="subs-gift-from">${priceLabel}</span>
      <span class="subs-gift-card-toggle" aria-hidden="true">+</span>
    </div>
    <form class="gift-inline-form" data-gift-form method="post" action="/subscriptions/gift" hidden>
      <input type="hidden" name="_csrf" value="${token}">
      <input type="hidden" name="kind" value="${kind}">
      <div class="fld">
        <label for="gift-${kind}-sender">Your Name *</label>
        <input id="gift-${kind}-sender" name="sender_name" required maxlength="120">
      </div>
      <div class="fld">
        <label for="gift-${kind}-semail">Your Email *</label>
        <input id="gift-${kind}-semail" name="sender_email" type="email" required maxlength="200" autocomplete="email">
      </div>
      <div class="fld">
        <label for="gift-${kind}-rname">Recipient's Name *</label>
        <input id="gift-${kind}-rname" name="recipient_name" required maxlength="120">
      </div>
      <div class="fld">
        <label for="gift-${kind}-remail">Recipient's Email *</label>
        <input id="gift-${kind}-remail" name="recipient_email" type="email" required maxlength="200">
      </div>
      <div class="fld">
        <label for="gift-${kind}-date">Delivery Date</label>
        <input id="gift-${kind}-date" name="deliver_on" type="date">
      </div>
      <div class="fld">
        <label for="gift-${kind}-msg">Personal Message</label>
        <textarea id="gift-${kind}-msg" name="message" rows="3" maxlength="500"></textarea>
      </div>
      <button type="submit" class="gift-submit-btn">Send This Gift</button>
    </form>
  </div>`;
}

subs.post('/contact', async (c) => {
  const ip = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || 'unknown';
  const rl = await consume(c.env, { name: 'subs-contact-ip', limit: 5, periodSec: 3600 }, ip).catch(() => null);
  if (rl && !rl.allowed) {
    return c.redirect('/subscriptions?contact=rate_limited#contact', 303);
  }

  const form = await c.req.parseBody();
  const name = String(form.name ?? '').trim().slice(0, 120);
  const email = String(form.email ?? '').trim().slice(0, 200);
  const message = String(form.message ?? '').trim().slice(0, 3000);

  if (!name || !email || !message) {
    return c.redirect('/subscriptions?contact=missing#contact', 303);
  }
  if (!EMAIL_RE.test(email)) {
    return c.redirect('/subscriptions?contact=invalid_email#contact', 303);
  }
  // Bot check before anything is emailed.
  if (!(await verifyTurnstile(c.env, String(form['cf-turnstile-response'] ?? ''), ip))) {
    return c.redirect('/subscriptions?contact=bot_check#contact', 303);
  }

  // Save before emailing so a mail failure does not lose the message; a failed save
  // still emails the studio rather than dropping the submission.
  try {
    await saveContactMessage(c.env.DB, { name, email, message });
  } catch (err) {
    console.warn('subs.contact.persist.failed', err instanceof Error ? err.message : String(err));
  }

  const studioHtml = `<!DOCTYPE html><html><body style="font-family:Helvetica,Arial,sans-serif;color:#2c4a38;background:#F5F0E8;padding:40px;">
    <table style="max-width:560px;margin:0 auto;background:#fefdfb;border-radius:12px;padding:32px;border:1px solid #b8d4c4;">
      <tr><td>
        <h1 style="font-family:Georgia,serif;font-size:22px;margin:0 0 16px;color:#2c4a38;">New contact message</h1>
        <p style="font-size:14px;margin:0 0 8px;"><strong>From:</strong> ${escapeHtml(name)} &lt;${escapeHtml(email)}&gt;</p>
        <hr style="border:none;border-top:1px solid #b8d4c4;margin:16px 0;">
        <p style="font-size:14px;line-height:1.6;white-space:pre-wrap;color:#2c4a38;">${escapeHtml(message)}</p>
      </td></tr>
    </table>
  </body></html>`;

  c.executionCtx.waitUntil(
    sendEmail(c.env, {
      to: 'FromOurHandToYours.CT@gmail.com',
      subject: `New contact message — ${name}`,
      html: studioHtml,
      replyTo: email,
    }).catch((err) => console.warn('subs.contact.email.failed', err instanceof Error ? err.message : String(err)))
  );
  // Phone alert beside the studio email: the sender's first name only, never the message.
  c.executionCtx.waitUntil(
    sendStudioAlert(c.env, {
      title: 'Contact message',
      message: `New message from ${alertFirstName(name) || 'a visitor'}. The full message is in the studio inbox.`,
    })
  );

  return c.redirect('/subscriptions?contact=sent#contact', 303);
});

subs.post('/gift', async (c) => {
  const ip = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || 'unknown';
  const rl = await consume(c.env, { name: 'subs-gift-ip', limit: 5, periodSec: 3600 }, ip).catch(() => null);
  if (rl && !rl.allowed) {
    return c.redirect('/subscriptions?gift=rate_limited#gift', 303);
  }

  const form = await c.req.parseBody();
  const kind = String(form.kind ?? '').trim() === 'subscription' ? 'subscription' : 'set';
  const sender = String(form.sender_name ?? '').trim().slice(0, 120);
  const senderEmail = String(form.sender_email ?? '').trim().slice(0, 200);
  const recipientName = String(form.recipient_name ?? '').trim().slice(0, 120);
  const recipientEmail = String(form.recipient_email ?? '').trim().slice(0, 200);
  const deliverOn = String(form.deliver_on ?? '').trim().slice(0, 20);
  const message = String(form.message ?? '').trim().slice(0, 500);

  if (!sender || !senderEmail || !recipientName || !recipientEmail) {
    return c.redirect('/subscriptions?gift=missing#gift', 303);
  }
  if (!EMAIL_RE.test(senderEmail)) {
    return c.redirect('/subscriptions?gift=invalid_buyer_email#gift', 303);
  }
  if (!EMAIL_RE.test(recipientEmail)) {
    return c.redirect('/subscriptions?gift=invalid_email#gift', 303);
  }

  // Fixed-price gifts per the brand spec: $40 (set) / $120 (subscription).
  const amount = kind === 'subscription' ? 12000 : 4000;
  const lineName = kind === 'subscription' ? 'Gift a Subscription' : 'Gift a Set';

  // Build the Square payment link. We use ad-hoc line items rather than catalog SKUs
  // so the studio doesn't need to maintain "Gift a Set" / "Gift a Subscription" SKUs.
  // Metadata travels with the order to the webhook, which sends the recipient email
  // once payment clears, or on the chosen date through the daily cron (src/lib/gift-delivery.ts).
  const idem = (await sha256Hex(`gift|${kind}|${sender}|${recipientEmail}|${deliverOn}|${Date.now()}`)).slice(0, 40);
  let paymentLinkUrl = '';
  let squareOrderId: string | null = null;
  try {
    const resp = await squareFetch<{ payment_link?: { url: string; order_id?: string } }>(c.env, '/v2/online-checkout/payment-links', {
      method: 'POST',
      idempotencyKey: idem,
      body: {
        order: {
          location_id: c.env.SQUARE_LOCATION_ID,
          reference_id: idem,
          line_items: [
            {
              name: lineName,
              quantity: '1',
              base_price_money: { amount, currency: 'USD' },
              note: `For ${recipientName} <${recipientEmail}>`,
            },
          ],
          metadata: {
            fothy_kind: kind === 'subscription' ? 'gift_subscription' : 'gift_set',
            gift_sender_name: sender,
            gift_sender_email: senderEmail,
            gift_recipient_name: recipientName,
            gift_recipient_email: recipientEmail,
            gift_deliver_on: deliverOn,
            gift_message: message.slice(0, 250), // Square metadata value cap
          },
        },
        checkout_options: {
          redirect_url: `${c.env.SITE_ORIGIN}/checkout/return?gift=1`,
          ask_for_shipping_address: false,
          allow_tipping: false,
          enable_coupon: false,
          enable_loyalty: false,
        },
        // Prefills Square's payment page; the metadata copy keeps it on the order.
        pre_populated_data: { buyer_email: senderEmail },
      },
    });
    paymentLinkUrl = resp.payment_link?.url ?? '';
    squareOrderId = resp.payment_link?.order_id ?? null;
  } catch (err) {
    console.warn('subs.gift.checkout.failed', { error: err instanceof Error ? err.message : String(err) });
    return c.redirect('/subscriptions?gift=checkout_failed#gift', 303);
  }
  if (!paymentLinkUrl) {
    return c.redirect('/subscriptions?gift=checkout_failed#gift', 303);
  }

  // Started gift, saved as 'link_created' so /admin/orders lists it (with the buyer's
  // email) until the payment webhook marks it paid (src/lib/gift-purchases.ts). A failed
  // save is logged and the buyer still goes on to pay: the link already exists in Square.
  await recordGiftPurchase(c.env.DB, {
    id: idem, square_order_id: squareOrderId, gift_kind: kind === 'subscription' ? 'gift_subscription' : 'gift_set',
    sender_name: sender, sender_email: senderEmail, recipient_name: recipientName, recipient_email: recipientEmail,
    amount_cents: amount, payment_link_url: paymentLinkUrl,
  }).catch((err) => console.warn('subs.gift.record.failed', err instanceof Error ? err.message : String(err)));

  // Notify the studio of the pending gift purchase (audit trail; once Square confirms
  // payment the webhook sends the recipient email, or stores it for its chosen date).
  const studioHtml = `<!DOCTYPE html><html><body style="font-family:Helvetica,Arial,sans-serif;color:#2c4a38;background:#F5F0E8;padding:40px;">
    <table style="max-width:560px;margin:0 auto;background:#fefdfb;border-radius:12px;padding:32px;border:1px solid #b8d4c4;">
      <tr><td>
        <h1 style="font-family:Georgia,serif;font-size:22px;margin:0 0 16px;color:#2c4a38;">Gift purchase started — ${lineName}</h1>
        <p style="font-size:14px;margin:0 0 6px;"><strong>From:</strong> ${escapeHtml(sender)}</p>
        <p style="font-size:14px;margin:0 0 6px;"><strong>To:</strong> ${escapeHtml(recipientName)} &lt;${escapeHtml(recipientEmail)}&gt;</p>
        <p style="font-size:14px;margin:0 0 6px;"><strong>Amount:</strong> ${formatMoneyCents(amount)}</p>
        ${deliverOn ? `<p style="font-size:14px;margin:0 0 6px;"><strong>Deliver on:</strong> ${escapeHtml(deliverOn)}</p>` : ''}
        ${message ? `<hr style="border:none;border-top:1px solid #b8d4c4;margin:16px 0;"><p style="font-size:14px;line-height:1.6;white-space:pre-wrap;color:#2c4a38;">${escapeHtml(message)}</p>` : ''}
        <p style="font-size:12px;color:#8aa898;margin-top:18px;">Awaiting payment confirmation from Square.</p>
      </td></tr>
    </table>
  </body></html>`;

  c.executionCtx.waitUntil(
    sendEmail(c.env, {
      to: 'FromOurHandToYours.CT@gmail.com',
      subject: `Gift purchase started — ${lineName} for ${recipientName}`,
      html: studioHtml,
    }).catch((err) => console.warn('subs.gift.email.failed', err instanceof Error ? err.message : String(err)))
  );

  // Send sender straight to Square to pay.
  return c.redirect(paymentLinkUrl, 303);
});

subs.post('/subscribe', requireAuth, async (c) => {
  const userId = c.get('user_id')!;
  const form = await c.req.parseBody();
  const planVariationId = String(form.plan_variation_id ?? '');
  if (!/^[A-Z0-9]{16,32}$/.test(planVariationId)) {
    return c.redirect('/subscriptions?error=invalid_plan', 303);
  }
  const visiblePlans = await listSubscriptionPlans(c.env).catch(() => []);
  const planFound = visiblePlans.some((p) => p.variations.some((v) => v.id === planVariationId));
  if (!planFound) {
    return c.redirect('/subscriptions?error=invalid_plan', 303);
  }
  let customerId: string | null = null;
  try {
    customerId = await ensureUserHasSquareCustomer(c.env, userId);
  } catch (err) {
    console.warn('subscribe.customer.link.failed', { error: err instanceof Error ? err.message : String(err) });
    return c.redirect('/subscriptions?error=customer_link', 303);
  }
  if (!customerId) return c.redirect('/subscriptions?error=customer_link', 303);

  const idempotencyKey = (await sha256Hex(`sub|${userId}|${planVariationId}|${crypto.randomUUID()}`)).slice(0, 40);
  const redirectUrl = `${c.env.SITE_ORIGIN}/checkout/return`;

  let url: string;
  try {
    const resp = await squareFetch<{ payment_link?: { url: string } }>(c.env, '/v2/online-checkout/payment-links', {
      method: 'POST',
      idempotencyKey,
      body: {
        order: {
          location_id: c.env.SQUARE_LOCATION_ID,
          customer_id: customerId,
          reference_id: idempotencyKey,
          line_items: [
            { catalog_object_id: planVariationId, quantity: '1' },
          ],
          metadata: {
            fothy_kind: 'subscription',
            fothy_user_id: String(userId),
          },
        },
        checkout_options: {
          redirect_url: redirectUrl,
          ask_for_shipping_address: true,
          allow_tipping: false,
          enable_coupon: false,
          enable_loyalty: false,
        },
      },
    });
    url = resp.payment_link?.url ?? '';
  } catch (err) {
    console.warn('subscribe.checkout.failed', { error: err instanceof Error ? err.message : String(err) });
    return c.redirect('/subscriptions?error=checkout', 303);
  }
  if (!url) return c.redirect('/subscriptions?error=checkout', 303);
  return c.redirect(url, 303);
});

function giftBannerFor(state: string) {
  if (state === 'sent') {
    return html`<div class="subs-contact-banner subs-contact-banner-ok" style="max-width:560px;margin:0 auto 18px;">Thanks, your gift request is on its way. We'll be in touch shortly to confirm and arrange delivery.</div>`;
  }
  if (state === 'missing') {
    return html`<div class="subs-contact-banner subs-contact-banner-err" style="max-width:560px;margin:0 auto 18px;">Please fill in your name, your email, the recipient's name, and their email.</div>`;
  }
  if (state === 'invalid_buyer_email') {
    return html`<div class="subs-contact-banner subs-contact-banner-err" style="max-width:560px;margin:0 auto 18px;">${INVALID_EMAIL}</div>`;
  }
  if (state === 'invalid_email') {
    return html`<div class="subs-contact-banner subs-contact-banner-err" style="max-width:560px;margin:0 auto 18px;">That recipient email address doesn't look right. Please double-check it.</div>`;
  }
  if (state === 'rate_limited') {
    return html`<div class="subs-contact-banner subs-contact-banner-err" style="max-width:560px;margin:0 auto 18px;">You've sent a lot of gift requests recently. Please try again in an hour.</div>`;
  }
  if (state === 'checkout_failed') {
    return html`<div class="subs-contact-banner subs-contact-banner-err" style="max-width:560px;margin:0 auto 18px;">We couldn't reach our payment processor. Please try again. If it keeps happening, email noreply@fromourhandtoyours.com.</div>`;
  }
  return '';
}

function contactBannerFor(state: string) {
  if (state === 'sent') {
    return html`<div class="subs-contact-banner subs-contact-banner-ok">Thanks, your message is on its way. We'll be in touch soon.</div>`;
  }
  if (state === 'missing') {
    return html`<div class="subs-contact-banner subs-contact-banner-err">Please fill in your name, email, and message.</div>`;
  }
  if (state === 'invalid_email') {
    return html`<div class="subs-contact-banner subs-contact-banner-err">${INVALID_EMAIL}</div>`;
  }
  if (state === 'rate_limited') {
    return html`<div class="subs-contact-banner subs-contact-banner-err">You've sent a lot of messages recently. Please try again in an hour or email us directly.</div>`;
  }
  if (state === 'bot_check') {
    return html`<div class="subs-contact-banner subs-contact-banner-err">${CONTACT_BOT_CHECK}</div>`;
  }
  return '';
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export default subs;
