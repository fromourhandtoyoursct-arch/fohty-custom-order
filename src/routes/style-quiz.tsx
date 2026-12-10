import { Hono } from 'hono';
import { html, raw } from 'hono/html';
import { Layout } from '../views/layout';
import { csrfToken } from '../lib/csrf';
import { consume } from '../lib/rate-limit';
import { sendEmail } from '../lib/email';
import { alertFirstName, sendStudioAlert } from '../lib/alerts';
import { STUDIO_EMAIL } from '../lib/admin';
// catalog fetch removed — the redundant "inventory" pane was dropped from this page.
import type { Env, HonoVars } from '../types';

const styleQuiz = new Hono<{ Bindings: Env; Variables: HonoVars }>();

const TIER_DATA = {
  classic: { name: 'Classic', label: 'Classic Plan', p3: { perSet: 40, total: 120 }, p6: { perSet: 36, total: 216 } },
  luxe:    { name: 'Luxe',    label: 'Luxe Plan',    p3: { perSet: 50, total: 150 }, p6: { perSet: 45, total: 270 } },
};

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

/**
 * The plan tier from the quiz answers (CLAUDE.md): solid or simple = Classic,
 * bold = Luxe. LUXE_WHEN is the one source of this rule: the server uses it for
 * the order, and the page prints it (#sq-tier-rule) for public/js/style-quiz.js,
 * which shows the price of the same tier.
 */
const LUXE_WHEN = { type: 'design', design: 'bold' };
export function tierFor(type: string, design: string): 'classic' | 'luxe' {
  return type === LUXE_WHEN.type && design === LUXE_WHEN.design ? 'luxe' : 'classic';
}

function errorMessage(code: string): string {
  switch (code) {
    case 'invalid_email': return 'Please enter a valid email address.';
    case 'rate_limited': return 'Too many orders from this connection. Please try again in an hour or email us at ' + STUDIO_EMAIL + '.';
    default: return 'Something went wrong. Please try again.';
  }
}

styleQuiz.get('/', async (c) => {
  // The tier is set by the answers (tierFor), never by ?plan=. Classic prices are
  // shown until the profile step, where the page script sets the tier.
  const tier = TIER_DATA.classic;
  const error = c.req.query('error');

  return c.html(
    Layout({
      c,
      title: 'Style Quiz',
      description: 'Tell us your style — our nail tech will curate sets just for you.',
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
                <div class="sq-head"><h2 class="sq-q">Across all nails — or accent nails only?</h2></div>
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
                      <div class="sq-cart-name" data-sq-cart-name>—</div>
                      <div class="sq-cart-specs" data-sq-cart-specs>—</div>
                    </div>
                    <div class="sq-cart-price" data-sq-cart-price>—</div>
                  </div>
                  <hr class="sq-div">
                  <div class="sq-ship">
                    <div class="sq-ship-label">Shipping method</div>
                    <button type="button" class="sq-ship-row on" data-sq-ship="standard">
                      <span class="sq-radio on"></span>
                      <div class="sq-ship-body"><div class="sq-ship-name">Standard Shipping</div><div class="sq-ship-sub">Delivered in 3 to 7 business days</div></div>
                      <div class="sq-ship-cost">$5.99</div>
                    </button>
                    <button type="button" class="sq-ship-row" data-sq-ship="rush">
                      <span class="sq-radio"></span>
                      <div class="sq-ship-body"><div class="sq-ship-name">Rush Shipping</div><div class="sq-ship-sub">Ships next business day, priority delivery</div></div>
                      <div class="sq-ship-cost">$14.99</div>
                    </button>
                  </div>
                  <hr class="sq-div">
                  <div class="sq-sum">
                    <div class="sq-sum-row"><span>Subscription</span><span data-sq-sum-sub>—</span></div>
                    <div class="sq-sum-row"><span>Shipping</span><span data-sq-sum-ship>$5.99</span></div>
                    <div class="sq-sum-row"><span>Tax</span><span class="sq-sum-it">Calculated at checkout</span></div>
                    <div class="sq-sum-row sq-sum-total"><span>Total before tax</span><span data-sq-sum-total>—</span></div>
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
                      <div class="sq-fld"><label>Email <span class="sq-req">*</span></label><input type="email" name="email" required maxlength="200" placeholder="you@example.com"></div>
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
                      <div class="sq-fld"><label>State <span class="sq-req">*</span></label><input name="state" required maxlength="2"></div>
                      <div class="sq-fld"><label>ZIP <span class="sq-req">*</span></label><input name="zip" required maxlength="12"></div>
                    </div>
                  </div>
                  <div class="sq-co-section">
                    <div class="sq-co-label">Payment</div>
                    <p style="color: var(--ink-2); font-size: 13px; margin-bottom: 10px;">You'll complete payment on our secure Square page. We never see your card number.</p>
                  </div>
                  <p class="sq-fine">Nail Tech's Pick sets are final sale. Your style profile is creative direction, not a guarantee.</p>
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
        <script src="/js/style-quiz.js" defer></script>`,
    })
  );
});

styleQuiz.get('/thanks', (c) => {
  const plan = String(c.req.query('plan') ?? '').toLowerCase();
  const tier = plan === 'luxe' ? 'Luxe' : 'Classic';
  return c.html(
    Layout({
      c,
      title: 'Style saved',
      children: html`
        <section class="sq-page">
          <div class="wrap" style="max-width: 640px; text-align: center;">
            <div class="co-confirm">
              <div class="co-confirm-check">
                <svg viewBox="0 0 32 32" width="30" height="30" fill="none" stroke="#F5F0E8" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M7 16.5l6 6 12-12"></path>
                </svg>
              </div>
              <h2 class="co-confirm-head">Order received!</h2>
              <p class="co-confirm-text">Your ${tier} subscription brief has been sent to our nail technician. You'll receive a confirmation email and we'll be in touch within 1-2 business days to finalize your first set.</p>
              <p class="co-confirm-text co-studio-line">We'll reach out by email to walk you through the next steps before any charges.</p>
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

styleQuiz.post('/submit', async (c) => {
  const ip = c.req.header('cf-connecting-ip') || 'unknown';
  const rl = await consume(c.env, { name: 'style-quiz-ip', limit: 10, periodSec: 3600 }, ip).catch(() => null);
  if (rl && !rl.allowed) {
    return c.redirect('/style-quiz?error=rate_limited', 303);
  }
  const form = await c.req.parseBody();
  const get = (k: string) => String(form[k] ?? '').trim().slice(0, 200);

  const mode = get('mode'); // 'inventory' or 'techpick'
  const skuId = get('sku_id');
  const commitment = get('commitment');
  const shape = get('shape');
  const length = get('length');
  const type = get('type');
  const tone = get('tone');
  const design = get('design');
  const plan = TIER_DATA[tierFor(type, design)].name;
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
  const state = get('state').toUpperCase();
  const zip = get('zip');

  const userId = c.get('user_id');
  if (!email && userId) {
    const user = await c.env.DB.prepare(`SELECT email FROM users WHERE id = ?`).bind(userId).first<{ email: string }>().catch(() => null);
    if (user?.email) email = user.email;
  }
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return c.redirect('/style-quiz?error=invalid_email', 303);
  }

  const studioHtml = `<!DOCTYPE html><html><body style="font-family:Helvetica,Arial,sans-serif;color:#2c4a38;background:#F5F0E8;padding:24px;">
    <table style="max-width:640px;margin:0 auto;background:#fefdfb;border-radius:12px;padding:32px;border:1px solid #b8d4c4;">
      <tr><td>
        <h1 style="font-family:Georgia,serif;font-size:22px;margin:0 0 16px;color:#2c4a38;">New ${esc(plan)} subscription · ${esc(mode === 'inventory' ? 'Inventory pick' : "Nail Tech's Pick")}</h1>
        <table style="width:100%;border-collapse:collapse;">
          ${row('Plan', `${plan} · ${commitment} months`)}
          ${row('Customer', `${first} ${last} · ${email}${phone ? ` · ${phone}` : ''}`)}
          ${row('Ship to', `${street}${apt ? ', ' + apt : ''}, ${city}, ${state} ${zip}`)}
          ${row('Shipping', shipping === 'rush' ? 'Rush ($14.99)' : 'Standard ($5.99)')}
          ${mode === 'inventory' ? row('First set SKU', skuId) : ''}
          ${mode === 'techpick' ? `
            ${row('Shape', shape)}
            ${row('Length', length)}
            ${row('Type', type)}
            ${tone ? row('Tone', tone) : ''}
            ${design ? row('Design', design) : ''}
            ${scope ? row('Scope', scope) : ''}
            ${row('Colors', colors)}
          ` : ''}
        </table>
      </td></tr>
    </table>
  </body></html>`;

  c.executionCtx.waitUntil(
    Promise.all([
      sendEmail(c.env, {
        to: 'FromOurHandToYours.CT@gmail.com',
        subject: `New ${plan} subscription brief — ${first} ${last}`,
        html: studioHtml,
        replyTo: email,
      }),
      sendEmail(c.env, {
        to: email,
        subject: `We received your ${plan} subscription brief`,
        html: `<!DOCTYPE html><html><body style="font-family:Helvetica,Arial,sans-serif;color:#2c4a38;background:#F5F0E8;padding:40px;">
          <table style="max-width:520px;margin:0 auto;background:#fefdfb;border-radius:12px;padding:32px;border:1px solid #b8d4c4;">
            <tr><td>
              <h1 style="font-family:Georgia,serif;font-size:24px;margin:0 0 16px;color:#2c4a38;">You're all set, ${esc(first)}!</h1>
              <p style="font-size:15px;line-height:1.55;">We've received your ${esc(plan)} subscription brief and we'll have your first set ready soon.</p>
              <p style="font-size:15px;line-height:1.55;">We'll reach out within 1-2 business days to walk you through the next steps before any charges.</p>
              <p style="font-style:italic;color:#96c8aa;margin-top:32px;font-family:Georgia,serif;">With love,<br>From Our Hand To Yours</p>
            </td></tr>
          </table>
        </body></html>`,
      }),
    ]).catch((err) => console.warn('style-quiz.email.failed', err instanceof Error ? err.message : String(err)))
  );
  // Phone alert beside the studio email; the term only when it is a number of months.
  c.executionCtx.waitUntil(
    sendStudioAlert(c.env, {
      title: 'Subscription brief',
      message: `${alertFirstName(first) || 'A customer'} sent a subscription brief. ${TIER_DATA[plan === 'Luxe' ? 'luxe' : 'classic'].label}, ${/^\d{1,2}$/.test(commitment) ? `${commitment} months` : 'term not given'}.`,
    })
  );

  return c.redirect(`/style-quiz/thanks?plan=${encodeURIComponent(plan.toLowerCase())}`, 303);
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

function row(label: string, value: string): string {
  if (!value) return '';
  return `<tr><td style="padding:6px 12px 6px 0;color:#5a7a68;font-size:13px;width:140px;vertical-align:top;">${esc(label)}</td><td style="padding:6px 0;color:#2c4a38;font-size:14px;">${esc(value)}</td></tr>`;
}
function esc(s: string): string {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export default styleQuiz;
