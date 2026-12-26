import { Hono } from 'hono';
import { html, raw } from 'hono/html';
import { Layout } from '../views/layout';
import { csrfToken } from '../lib/csrf';
import { consume } from '../lib/rate-limit';
import { STUDIO_EMAIL } from '../lib/admin';
import { requireAuth, requireAuthFrom } from '../middleware/auth';
import { CheckoutError, createPaymentLink, shippingCentsFor } from '../lib/checkout';
import { LUXE_WHEN, QUIZ_CART_PREFIX, TIER_DATA, tierFor, type QuizAnswers } from '../lib/style-quiz-orders';
import { accountSizes, readSizesForm, saveAccountSizes, sizePills } from '../lib/nail-sizes';
import { sizeBox } from '../views/nail-sizes';
import { STATE_ERROR, stateCode } from '../lib/us-states';
import { shippingTiming, STANDARD_DELIVERY } from '../lib/shipping-timing';
import { stateLookupTag } from '../views/us-states';
// catalog fetch removed — the redundant "inventory" pane was dropped from this page.
import type { Env, HonoVars } from '../types';

const styleQuiz = new Hono<{ Bindings: Env; Variables: HonoVars }>();

const COLOR_OPTS = [
  { id: 'neutrals', label: 'Neutrals + nudes', dot: 'linear-gradient(135deg, #E8D8C0 0%, #C9A98A 100%)' },
  { id: 'pinks',    label: 'Pinks + reds',     dot: 'linear-gradient(135deg, #F4B5C2 0%, #B43F46 100%)' },
  { id: 'earth',    label: 'Earth tones',      dot: 'linear-gradient(135deg, #A88864 0%, #6B7A4A 100%)' },
  { id: 'pastels',  label: 'Pastels',          dot: 'linear-gradient(135deg, #D8C9E8 0%, #BFE3D2 100%)' },
  { id: 'moody',    label: 'Darks + moody',    dot: 'linear-gradient(135deg, #4A3B5C 0%, #1F2A44 100%)' },
  { id: 'bold',     label: 'Bright + bold',    dot: 'linear-gradient(135deg, #F08672 0%, #3CA9B8 100%)' },
];

const SHAPES = ['Round', 'Square', 'Squoval', 'Almond', 'Coffin', 'Stiletto', 'Not sure'];
const LENGTHS = ['Short', 'Medium', 'Long', 'Extra Long', 'Not sure'];

// The plan tier comes from the answers: tierFor and LUXE_WHEN in src/lib/style-quiz-orders.ts.

function errorMessage(code: string): string {
  switch (code) {
    case 'invalid_email': return 'Please enter a valid email address.';
    case 'invalid_plan': return 'Please choose a 3 or 6 month plan.';
    case 'invalid_state': return STATE_ERROR;
    case 'payment': return 'We could not open the payment page. Nothing has been charged. Please try again, or email us at ' + STUDIO_EMAIL + '.';
    case 'rate_limited': return 'Too many orders from this connection. Please try again in an hour or email us at ' + STUDIO_EMAIL + '.';
    default: return 'Something went wrong. Please try again.';
  }
}

// A quiz subscription needs an account (#32): requireAuth sends a signed-out visitor to
// /login?return_to=/style-quiz before the quiz starts.
styleQuiz.get('/', requireAuth, async (c) => {
  // The tier is set by the answers (tierFor), never by ?plan=. Classic prices are
  // shown until the profile step, where the page script sets the tier.
  const tier = TIER_DATA.classic;
  const error = c.req.query('error');
  const email = c.get('user_email')!; // set with user_id: requireAuth guards this route
  const saved = await accountSizes(c.env.DB, c.get('user_id')!);

  return c.html(
    Layout({
      c,
      title: 'Style Quiz',
      description: 'Tell us your style, and our nail tech will curate sets just for you.',
      children: html`
        <section class="sq-page">
          <div class="sq-wrap" data-sq-wrap>

            <div class="sq-tier-banner">
              <span class="sq-tier-eyebrow">Made For You, Monthly</span>
              <span class="sq-tier-divider">·</span>
              <span class="sq-tier-pill" data-sq-tier-label>Plan set by your answers</span>
            </div>

            ${error ? html`<div class="alert alert-error">${errorMessage(error)}</div>` : ''}

            <div class="sq-progress"><div class="sq-progress-fill" data-sq-fill style="width: 0%;"></div></div>

            <form class="sq-form" method="post" action="/style-quiz/submit" data-sq-form>
              <input type="hidden" name="_csrf" value="${csrfToken(c)}">
              <input type="hidden" name="mode" value="techpick" data-sq-mode>
              <input type="hidden" name="commitment" value="" data-sq-commit>
              <input type="hidden" name="shape" value="" data-sq-ans-shape>
              <input type="hidden" name="length" value="" data-sq-ans-length>
              <input type="hidden" name="type" value="" data-sq-ans-type>
              <input type="hidden" name="tone" value="" data-sq-ans-tone>
              <input type="hidden" name="design" value="" data-sq-ans-design>
              <input type="hidden" name="scope" value="" data-sq-ans-scope>
              <input type="hidden" name="colors" value="" data-sq-ans-colors>
              <input type="hidden" name="shipping" value="standard" data-sq-shipping>

              <!-- Q1 SHAPE -->
              <div class="sq-pane on" data-sq-pane="q1">
                <div class="sq-head"><h2 class="sq-q">Pick a nail shape</h2><p class="sq-sub">Any preference? "Not sure" is a perfectly fine answer.</p></div>
                <div class="sq-pills">${SHAPES.map((s) => html`<button type="button" class="sq-pill" data-sq-q="shape" data-sq-val="${s}">${s}</button>`)}</div>
                <div class="sq-nav">
                  <span></span>
                  <button type="button" class="sq-next" data-sq-go="next" disabled>Next</button>
                </div>
              </div>

              <!-- Q2 LENGTH -->
              <div class="sq-pane" data-sq-pane="q2" hidden>
                <div class="sq-head"><h2 class="sq-q">And a length?</h2></div>
                <div class="sq-pills">${LENGTHS.map((s) => html`<button type="button" class="sq-pill" data-sq-q="length" data-sq-val="${s}">${s}</button>`)}</div>
                <div class="sq-nav">
                  <button type="button" class="sq-back" data-sq-go="back">← Back</button>
                  <button type="button" class="sq-next" data-sq-go="next" disabled>Next</button>
                </div>
              </div>

              <!-- NAIL SIZES (both branches; the answer never changes the tier) -->
              <div class="sq-pane" data-sq-pane="sizes" hidden>
                <div class="sq-head"><h2 class="sq-q">Do you know your nail sizes?</h2></div>
                <div class="sq-pills">
                    ${sizePills(saved, 'sq-pill')}
                </div>
                ${sizeBox(saved, 'sq-sub sq-sz-all')}
                <div class="sq-nav">
                  <button type="button" class="sq-back" data-sq-go="back">← Back</button>
                  <button type="button" class="sq-next" data-sq-go="next">Next</button>
                </div>
              </div>

              <!-- Q3 TYPE -->
              <div class="sq-pane" data-sq-pane="q3" hidden>
                <div class="sq-head"><h2 class="sq-q">Solid color or designed sets?</h2></div>
                <div class="sq-cards-col">
                  <button type="button" class="sq-card" data-sq-q="type" data-sq-val="solid"><div class="sq-card-body"><div class="sq-card-title">Solid colors</div><div class="sq-card-sub">One color across the whole set, in different finishes.</div></div><span class="sq-radio"></span></button>
                  <button type="button" class="sq-card" data-sq-q="type" data-sq-val="design"><div class="sq-card-body"><div class="sq-card-title">Designs &amp; nail art</div><div class="sq-card-sub">French tips, line work, crystals, charms, and more.</div></div><span class="sq-radio"></span></button>
                </div>
                <div class="sq-nav">
                  <button type="button" class="sq-back" data-sq-go="back">← Back</button>
                  <button type="button" class="sq-next" data-sq-go="next" disabled>Next</button>
                </div>
              </div>

              <!-- Q4a TONE (solid branch) -->
              <div class="sq-pane" data-sq-pane="q4a" hidden>
                <div class="sq-head"><h2 class="sq-q">Bright or neutral?</h2></div>
                <div class="sq-cards-col">
                  <button type="button" class="sq-card" data-sq-q="tone" data-sq-val="bright"><div class="sq-card-body"><div class="sq-card-title">Bright + bold</div><div class="sq-card-sub">Saturated colors that turn heads.</div></div><span class="sq-radio"></span></button>
                  <button type="button" class="sq-card" data-sq-q="tone" data-sq-val="neutral"><div class="sq-card-body"><div class="sq-card-title">Soft + neutral</div><div class="sq-card-sub">Milky nudes, dusty cream, quiet beauty.</div></div><span class="sq-radio"></span></button>
                </div>
                <div class="sq-nav">
                  <button type="button" class="sq-back" data-sq-go="back">← Back</button>
                  <button type="button" class="sq-next" data-sq-go="next" disabled>Next</button>
                </div>
              </div>

              <!-- Q4b DESIGN (design branch) -->
              <div class="sq-pane" data-sq-pane="q4b" hidden>
                <div class="sq-head"><h2 class="sq-q">Simple or bold?</h2></div>
                <div class="sq-cards-col">
                  <button type="button" class="sq-card" data-sq-q="design" data-sq-val="simple"><div class="sq-card-body"><div class="sq-card-title">Simple + classy</div><div class="sq-card-sub">Modern french, thin line work, refined accents.</div></div><span class="sq-radio"></span></button>
                  <button type="button" class="sq-card" data-sq-q="design" data-sq-val="bold"><div class="sq-card-body"><div class="sq-card-title">Bold + expressive</div><div class="sq-card-sub">Nail art, multi-technique, crystals and charms.</div></div><span class="sq-radio"></span></button>
                </div>
                <div class="sq-nav">
                  <button type="button" class="sq-back" data-sq-go="back">← Back</button>
                  <button type="button" class="sq-next" data-sq-go="next" disabled>Next</button>
                </div>
              </div>

              <!-- Q5 SCOPE (only design branch) -->
              <div class="sq-pane" data-sq-pane="q5" hidden>
                <div class="sq-head"><h2 class="sq-q">Across all nails, or accent nails only?</h2></div>
                <div class="sq-cards-col">
                  <button type="button" class="sq-card" data-sq-q="scope" data-sq-val="all"><div class="sq-card-body"><div class="sq-card-title">All nails</div><div class="sq-card-sub">Cohesive detail across every finger.</div></div><span class="sq-radio"></span></button>
                  <button type="button" class="sq-card" data-sq-q="scope" data-sq-val="accent"><div class="sq-card-body"><div class="sq-card-title">Accent nails</div><div class="sq-card-sub">Mostly solid, with a few statement nails.</div></div><span class="sq-radio"></span></button>
                </div>
                <div class="sq-nav">
                  <button type="button" class="sq-back" data-sq-go="back">← Back</button>
                  <button type="button" class="sq-next" data-sq-go="next" disabled>Next</button>
                </div>
              </div>

              <!-- Q6 COLORS -->
              <div class="sq-pane" data-sq-pane="q6" hidden>
                <div class="sq-head"><h2 class="sq-q">Which color families pull you in?</h2><p class="sq-sub">Pick all that apply.</p></div>
                <div class="sq-color-grid">
                  ${COLOR_OPTS.map((co) => html`<button type="button" class="sq-cpill" data-sq-color="${co.id}">
                    <span class="sq-cdot" style="background: ${co.dot};"></span>
                    <span>${co.label}</span>
                  </button>`)}
                </div>
                <div class="sq-nav">
                  <button type="button" class="sq-back" data-sq-go="back">← Back</button>
                  <button type="button" class="sq-next" data-sq-go="next" disabled>See My Style</button>
                </div>
              </div>

              <!-- PROFILE -->
              <div class="sq-pane" data-sq-pane="profile" hidden>
                <div class="sq-result">
                  <span class="sq-result-badge">Your Style Profile</span>
                  <h2 class="sq-result-name" data-sq-profile-name>Your Style</h2>
                  <div class="sq-tags" data-sq-profile-tags></div>
                  <div class="sq-swatches" data-sq-profile-swatches></div>
                  <div class="sq-meaning">
                    <div class="sq-meaning-title">What this means for your sets</div>
                    <p class="sq-meaning-text" data-sq-profile-text></p>
                  </div>
                </div>
                ${commitBlock(tier)}
                <div class="sq-nav">
                  <button type="button" class="sq-back" data-sq-go="back">← Back</button>
                  <button type="button" class="sq-next" data-sq-go="next" disabled>Add to Cart</button>
                </div>
              </div>

              <!-- CART -->
              <div class="sq-pane" data-sq-pane="cart" hidden>
                <div class="sq-cart">
                  <h2 class="sq-cart-head">Your Cart</h2>
                  <div class="sq-cart-item">
                    <div class="sq-cart-body">
                      <div class="sq-cart-name" data-sq-cart-name></div>
                      <div class="sq-cart-specs" data-sq-cart-specs></div>
                    </div>
                    <div class="sq-cart-price" data-sq-cart-price></div>
                  </div>
                  <hr class="sq-div">
                  <div class="sq-ship">
                    <div class="sq-ship-label">Shipping method</div>
                    <button type="button" class="sq-ship-row on" data-sq-ship="standard">
                      <span class="sq-radio on"></span>
                      <div class="sq-ship-body"><div class="sq-ship-name">Standard Shipping</div><div class="sq-ship-sub">${STANDARD_DELIVERY}</div></div>
                      <div class="sq-ship-cost">$5.99</div>
                    </button>
                    <button type="button" class="sq-ship-row" data-sq-ship="rush">
                      <span class="sq-radio"></span>
                      <div class="sq-ship-body"><div class="sq-ship-name">Rush Shipping</div><div class="sq-ship-sub">${shippingTiming(false).rush}</div></div>
                      <div class="sq-ship-cost">$14.99</div>
                    </button>
                  </div>
                  <hr class="sq-div">
                  <div class="sq-sum">
                    <div class="sq-sum-row"><span>Subscription</span><span data-sq-sum-sub></span></div>
                    <div class="sq-sum-row"><span>Shipping</span><span data-sq-sum-ship>$5.99</span></div>
                    <div class="sq-sum-row"><span>Tax</span><span class="sq-sum-it">Calculated at checkout</span></div>
                    <div class="sq-sum-row sq-sum-total"><span>Total before tax</span><span data-sq-sum-total></span></div>
                  </div>
                  <div class="sq-nav">
                    <button type="button" class="sq-back" data-sq-go="back">← Back</button>
                    <button type="button" class="sq-next" data-sq-go="next">Proceed to Checkout</button>
                  </div>
                </div>
              </div>

              <!-- CHECKOUT -->
              <div class="sq-pane" data-sq-pane="checkout" hidden>
                <div class="sq-cart">
                  <h2 class="sq-cart-head">Shipping &amp; Payment</h2>
                  <div class="sq-co-section">
                    <div class="sq-co-label">Contact Information</div>
                    <div class="sq-co-row sq-co-2">
                      <div class="sq-fld"><label>Email <span class="sq-req">*</span></label><input type="email" name="email" required maxlength="200" placeholder="you@example.com" value="${email}"></div>
                      <div class="sq-fld"><label>Phone</label><input type="tel" name="phone" maxlength="40" placeholder="Optional"></div>
                    </div>
                  </div>
                  <div class="sq-co-section">
                    <div class="sq-co-label">Shipping Address</div>
                    <div class="sq-co-row sq-co-2">
                      <div class="sq-fld"><label>First Name <span class="sq-req">*</span></label><input name="first" required maxlength="80"></div>
                      <div class="sq-fld"><label>Last Name <span class="sq-req">*</span></label><input name="last" required maxlength="80"></div>
                    </div>
                    <div class="sq-co-row"><div class="sq-fld"><label>Street Address <span class="sq-req">*</span></label><input name="street" required maxlength="160"></div></div>
                    <div class="sq-co-row"><div class="sq-fld"><label>Apt, Suite, Unit</label><input name="apt" maxlength="60"></div></div>
                    <div class="sq-co-row sq-co-3">
                      <div class="sq-fld"><label>City <span class="sq-req">*</span></label><input name="city" required maxlength="80"></div>
                      <div class="sq-fld"><label>State <span class="sq-req">*</span></label><input name="state" required maxlength="40" data-sq-state data-sq-state-error="${STATE_ERROR}"></div>
                      <div class="sq-fld"><label>ZIP <span class="sq-req">*</span></label><input name="zip" required maxlength="12"></div>
                    </div>
                  </div>
                  <div class="sq-co-section">
                    <div class="sq-co-label">Payment</div>
                    <p style="color: var(--ink-2); font-size: 13px; margin-bottom: 10px;">You'll complete payment on our secure Square page. We never see your card number.</p>
                  </div>
                  <p class="sq-fine">Nail Tech's Pick sets are final sale. Your style profile is creative direction, not a guarantee.</p>
                  <div class="alert alert-error" data-sq-error role="alert" hidden></div>
                  <div class="sq-nav">
                    <button type="button" class="sq-back" data-sq-go="back">← Back</button>
                    <button type="submit" class="sq-next" data-sq-submit>Place Order →</button>
                  </div>
                </div>
              </div>

            </form>
          </div>
        </section>

        <script type="application/json" id="sq-tier-data">${raw(JSON.stringify(TIER_DATA))}</script>
        <script type="application/json" id="sq-tier-rule">${raw(JSON.stringify(LUXE_WHEN))}</script>
        ${stateLookupTag()}
        <script src="/js/style-quiz.js" defer></script>
        <script src="/js/nail-sizes.js" defer></script>`,
    })
  );
});

styleQuiz.get('/thanks', (c) => {
  const plan = String(c.req.query('plan') ?? '').toLowerCase();
  const tier = plan === 'luxe' ? 'Luxe' : 'Classic';
  return c.html(
    Layout({
      c,
      title: 'Thank you',
      children: html`
        <section class="sq-page">
          <div class="wrap" style="max-width: 640px; text-align: center;">
            <div class="co-confirm">
              <div class="co-confirm-check">
                <svg viewBox="0 0 32 32" width="30" height="30" fill="none" stroke="#F5F0E8" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M7 16.5l6 6 12-12"></path>
                </svg>
              </div>
              <h2 class="co-confirm-head">Thank you!</h2>
              <p class="co-confirm-text">Your ${tier} plan is paid on Square. Your style brief goes to our nail technician as soon as Square confirms the payment, and you'll receive a confirmation email.</p>
              <p class="co-confirm-text co-studio-line">We'll be in touch within 1-2 business days about your first set.</p>
              <div style="display:inline-flex;gap:12px;margin-top:18px;flex-wrap:wrap;justify-content:center;">
                <a class="btn btn-primary" href="/catalog">Keep shopping</a>
                <a class="btn btn-secondary" href="/account">My account</a>
              </div>
              <p class="co-signoff">With love,<br>From Our Hand To Yours</p>
            </div>
          </div>
        </section>`,
    })
  );
});

/**
 * Place Order: saves the answers in D1 (style_quiz_orders), makes the Square payment
 * link for the plan total plus shipping (createPaymentLink, src/lib/checkout.ts), saves
 * Square's order id and sends the customer to Square. No email here: the payment
 * webhook sends them once Square reports the payment (sendQuizPaidEmails).
 * The page script posts with Accept: application/json and gets {url} or {error}, so an
 * error shows inline with the answers kept; a plain form post gets redirects.
 */
styleQuiz.post('/submit', requireAuthFrom('/style-quiz'), async (c) => {
  const wantsJson = (c.req.header('accept') ?? '').includes('application/json');
  const fail = (code: string, status: 400 | 429 | 502, message = errorMessage(code)) =>
    wantsJson ? c.json({ error: message }, status) : c.redirect(`/style-quiz?error=${code}`, 303);
  const ip = c.req.header('cf-connecting-ip') || 'unknown';
  const rl = await consume(c.env, { name: 'style-quiz-ip', limit: 10, periodSec: 3600 }, ip).catch(() => null);
  if (rl && !rl.allowed) {
    return fail('rate_limited', 429);
  }
  const form = await c.req.parseBody();
  const get = (k: string) => String(form[k] ?? '').trim().slice(0, 200);

  const mode = get('mode'); // 'techpick' (the page has no inventory pick)
  const commitment = get('commitment');
  const shape = get('shape');
  const length = get('length');
  const type = get('type');
  const tone = get('tone');
  const design = get('design');
  const tier = tierFor(type, design);
  const scope = get('scope');
  const colors = get('colors');
  const shipping = get('shipping');
  let email = get('email').toLowerCase();
  const phone = get('phone');
  const first = get('first');
  const last = get('last');
  const street = get('street');
  const apt = get('apt');
  const city = get('city');
  const state = stateCode(get('state'));
  const zip = get('zip');

  const userId = c.get('user_id')!; // set: requireAuth guards this route
  if (!email) email = c.get('user_email')!.toLowerCase();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return fail('invalid_email', 400);
  }
  // The term sets the charge, so only the two plans on the page are accepted.
  if (commitment !== '3' && commitment !== '6') {
    return fail('invalid_plan', 400);
  }
  // A code or full name only: Square never gets a wrong or cut state.
  if (!state) {
    return fail('invalid_state', 400);
  }

  const shippingMethod = shipping === 'rush' ? 'rush' : 'standard';
  const planCents = TIER_DATA[tier][commitment === '6' ? 'p6' : 'p3'].total * 100;
  // 32 hex characters: the payment link's idempotency key and Square reference_id (40 at most).
  const id = crypto.randomUUID().replace(/-/g, '');
  // The size answer goes to the studio brief only; the tier above comes from type and design alone.
  const nailSizes = readSizesForm(get);
  const answers: QuizAnswers = { mode, shape, length, nailSizes: nailSizes ?? undefined, type, tone, design, scope, colors, phone, first, last, street, apt, city, state, zip };
  const setStatus = (status: string, squareOrderId: string | null = null) =>
    c.env.DB.prepare(`UPDATE style_quiz_orders SET status = ?, square_order_id = ?, updated_at = unixepoch() WHERE id = ?`)
      .bind(status, squareOrderId, id).run();

  try {
    await c.env.DB.prepare(
      `INSERT INTO style_quiz_orders (id, user_id, email, tier, commitment, shipping, amount_cents, answers_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(id, userId, email, tier, Number(commitment), shippingMethod, planCents + shippingCentsFor(shippingMethod), JSON.stringify(answers)).run();
  } catch (err) {
    console.warn('style-quiz.save.failed', err instanceof Error ? err.message : String(err));
    return fail('payment', 502);
  }
  // Sizes given are saved on the account for next time, as a custom order does; "Send me all 24" never clears them.
  try {
    await saveAccountSizes(c.env.DB, userId, nailSizes);
  } catch (err) {
    console.warn('style-quiz.sizes.failed', err instanceof Error ? err.message : String(err));
  }

  try {
    const link = await createPaymentLink(c.env, {
      idempotencyKey: id,
      cartId: `${QUIZ_CART_PREFIX}${id}`,
      cartVersion: 0,
      lineItems: [{
        name: `Nail Tech's Pick: ${TIER_DATA[tier].label}, ${commitment} months`,
        quantity: '1',
        base_price_money: { amount: planCents, currency: 'USD' },
      }],
      currency: 'USD',
      shippingMethod,
      userId,
      buyerEmail: email,
      buyerAddress: { first_name: first, last_name: last, address_line_1: street, locality: city, administrative_district_level_1: state, postal_code: zip },
      redirectPath: `/style-quiz/thanks?plan=${tier}`,
    });
    await setStatus('link_created', link.squareOrderId ?? null);
    return wantsJson ? c.json({ url: link.paymentLinkUrl }) : c.redirect(link.paymentLinkUrl, 303);
  } catch (err) {
    console.warn('style-quiz.payment_link.failed', err instanceof Error ? err.message : String(err));
    await setStatus('link_failed').catch(() => undefined);
    // Square's own words only for a field the customer can fix (email, address, ZIP).
    return fail('payment', 502, err instanceof CheckoutError && err.field ? err.message : errorMessage('payment'));
  }
});

function commitBlock(tier: { name: string; label: string; p3: { perSet: number; total: number }; p6: { perSet: number; total: number } }) {
  return html`<div class="sq-commit">
    <div class="sq-commit-label">Choose your commitment:</div>
    <div class="sq-commit-cards">
      <button type="button" class="sq-commit-card" data-sq-commit-pick="3">
        <div class="sq-commit-term">3 months</div>
        <div class="sq-commit-price">$<span data-sq-per="p3">${tier.p3.perSet}</span><span>/set</span></div>
        <div class="sq-commit-total">$<span data-sq-total="p3">${tier.p3.total}</span> billed every 3 months</div>
      </button>
      <button type="button" class="sq-commit-card" data-sq-commit-pick="6">
        <span class="sq-commit-best">Best value</span>
        <div class="sq-commit-term">6 months</div>
        <div class="sq-commit-price">$<span data-sq-per="p6">${tier.p6.perSet}</span><span>/set</span></div>
        <div class="sq-commit-total">$<span data-sq-total="p6">${tier.p6.total}</span> billed every 6 months</div>
      </button>
    </div>
  </div>`;
}

export default styleQuiz;
