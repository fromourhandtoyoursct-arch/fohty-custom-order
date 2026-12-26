import { Hono } from 'hono';
import { html } from 'hono/html';
import { Layout } from '../views/layout';
import { csrfToken } from '../lib/csrf';
import { consultationLine } from '../lib/consultation';
import { consume } from '../lib/rate-limit';
import { escapeHtml, sendEmail } from '../lib/email';
import { buyerEmailHtml, P_STYLE, SIGN_OFF_TEXT } from '../lib/buyer-emails';
import { alertFirstName, sendStudioAlert } from '../lib/alerts';
import { turnstileWidget, verifyTurnstile } from '../lib/turnstile';
import { STUDIO_EMAIL } from '../lib/admin';
import { FINGERS, QUICK_PICKS, ensureCustomOrdersTable, fingerColor } from '../lib/custom-orders';
import { accountSizes, readSizesForm, saveAccountSizes, sizePills, sizesLine } from '../lib/nail-sizes';
import { sizeBox } from '../views/nail-sizes';
import { STATE_ERROR, stateCode } from '../lib/us-states';
import { stateLookupTag } from '../views/us-states';
import { requireAuth, requireAuthFrom } from '../middleware/auth';
import { MAX_PHOTOS, MAX_PHOTO_BYTES, MAX_TOTAL_BYTES, PHOTO_ACCEPT, PHOTO_HINT, attachmentName, pickPhotos, savePhotos } from '../lib/order-photos';
import type { Env, HonoVars } from '../types';

const customOrder = new Hono<{ Bindings: Env; Variables: HonoVars }>();

const SHAPES = ['Round', 'Square', 'Squoval', 'Almond', 'Coffin', 'Stiletto', 'Not Sure'];
const LENGTHS = ['Short', 'Medium', 'Long', 'Extra Long', 'Not Sure'];
const STYLES = ['Solid Color', 'French Tip', 'Ombre / Gradient', 'Glitter / Shimmer', 'Nail Art', 'Line Art', 'Foil', 'Crystals', 'Charms', 'Themed / Character', 'Other', 'Not Sure Yet'];
const FINISHES = ['Glossy', 'Matte', 'Chrome', 'Shimmer', 'Mix of Finishes', 'Not Sure'];
const UNIFORMITY = ['Yes, uniform look', 'No, I want variety', 'Open to suggestions'];
/** Each finger's text box placeholder (#43): design details only, since the color has its own picker. */
const FINGER_PLACEHOLDERS: Record<(typeof FINGERS)[number][0], string> = {
  thumb: 'e.g. glitter', index: 'e.g. glitter accent', middle: 'e.g. French tip', ring: 'e.g. crystals', pinky: 'e.g. line art',
};

/**
 * The color picker pop-up of step 3 (#43), from the approved mockup; public/js/color-picker.js opens it
 * for a finger and sets the heading's finger name. Sent hidden, so a page without JavaScript never shows it.
 */
function colorPicker() {
  return html`<div class="cp-scrim" data-cp-scrim hidden></div>
            <div class="cp" role="dialog" aria-modal="true" aria-labelledby="cp-title" data-cp hidden>
              <div class="cp-h"><h2 id="cp-title">Color for your <span data-cp-finger>thumb</span></h2><button type="button" class="cp-x" aria-label="Close" data-cp-close>&times;</button></div>
              <div class="cp-body">
                <div class="cp-wheel" tabindex="0" role="slider" aria-label="Color wheel, use the arrow keys to move" aria-valuemin="0" aria-valuemax="360" aria-valuenow="0" data-cp-wheel><i data-cp-marker></i></div>
                <div class="cp-side"><div class="cp-nail" data-cp-preview></div><div class="cp-code" data-cp-code aria-live="polite"></div></div>
              </div>
              <label class="cp-l" for="cp-range">Lighter or darker</label>
              <input type="range" class="cp-range" id="cp-range" min="0" max="100" step="any" value="50" data-cp-range>
              <div class="cp-l" id="cp-quick">Quick picks</div>
              <div class="cp-sw" role="group" aria-labelledby="cp-quick">
                ${QUICK_PICKS.map(([code, name]) => html`<button type="button" style="background:${code}" data-cp-quick="${code}"><span class="visually-hidden">${name}</span></button>`)}
              </div>
              <p class="cp-note">Colors can look a little different on each screen. We will match yours as closely as we can.</p>
              <div class="cp-a"><button type="button" class="btn btn-secondary btn-sm" data-cp-all>Use on all fingers</button><button type="button" class="btn btn-primary btn-sm" data-cp-use>Use this color</button></div>
            </div>`;
}
/** The owner's approved turnaround line (#26), on the form and its thanks page. */
const TURNAROUND_LINE = 'Custom orders have different turnaround times based on how detailed the design is. We will confirm your ship date by email.';
/** Sentences of the approved thank-you email (#26) that the thanks page repeats, so the two never disagree. */
const NOT_CONFIRMED_LINE = 'Your order is not confirmed yet.';
const CONFIRMATION_LINE = 'You will get a confirmation email from us within 1 to 2 business days with your price and ship date.';

// A custom order needs an account (#32): requireAuth sends a signed-out visitor to
// /login?return_to=/custom-order before the form starts, so nothing typed is lost.
customOrder.get('/', requireAuth, async (c) => {
  const error = c.req.query('error');
  const email = c.get('user_email')!; // set with user_id: requireAuth guards this route
  const saved = await accountSizes(c.env.DB, c.get('user_id')!);
  return c.html(
    Layout({
      c,
      title: 'Custom Press-On Nails, Made by Hand',
      description: 'Design your own press-on nails for any occasion. Choose the shape, length, colors and style, and we make them by hand.',
      children: html`
        <section class="co-page">
          <div class="co-hero">
            <div class="wrap">
              <h1 class="co-hero-title">From Our Hand To Yours</h1>
              <p class="co-hero-tag">Mix. Match. Make it <em>uniquely yours.</em></p>
            </div>
          </div>

          <div class="wrap">
            <div class="co-diffs">
              <div class="co-diff">
                <h3 class="co-diff-head">24 Nails. One Set.<br>Multiple Looks.</h3>
                <p class="co-diff-body">Mix, match, and make it uniquely yours. All sizes XS through XL included.</p>
              </div>
              <div class="co-diff">
                <h3 class="co-diff-head">Reusable &amp; Built to Last.</h3>
                <p class="co-diff-body">Remove, store, and re-apply. Your nails, your schedule.</p>
              </div>
              <div class="co-diff">
                <h3 class="co-diff-head">Handcrafted by a Licensed Nail Tech.</h3>
                <p class="co-diff-body">Every set is designed and built by hand. No machines, no kits, no shortcuts.</p>
              </div>
            </div>
          </div>

          <div class="wrap co-form-wrap" id="co-form">
            <h2 class="co-form-head">Design Your Custom Set</h2>
            <p class="co-form-sub">Tell us what you're dreaming up and request a quote. We'll reply within 1 to 2 business days with a price for your set. No payment is taken here.</p>
            <p class="co-form-sub">${TURNAROUND_LINE}</p>
            ${consultationLine(c.env, 'co-form-sub')}

            ${error
              ? html`<div class="alert alert-error">${errorMessage(error)}</div>`
              : ''}

            <div class="co-progress">
              <div class="co-progress-bar"><div class="co-progress-fill" data-co-fill style="width: 25%;"></div></div>
              <div class="co-progress-labels">
                <span class="co-progress-label co-state-on" data-co-label="1">You</span>
                <span class="co-progress-label co-state-off" data-co-label="2">Nails</span>
                <span class="co-progress-label co-state-off" data-co-label="3">Design</span>
                <span class="co-progress-label co-state-off" data-co-label="4">Finish</span>
              </div>
            </div>

            <form class="co-card" method="post" action="/custom-order/submit" enctype="multipart/form-data" data-co-form>
              <input type="hidden" name="_csrf" value="${csrfToken(c)}">

              <section class="co-step" data-co-pane="1">
                <h3 class="co-step-head">Let's start with you</h3>
                <p class="co-required-note">Fields marked with * are required</p>
                <div class="co-row co-row-2">
                  <div class="co-fld">
                    <label for="co-firstName">First Name <span class="co-req">*</span></label>
                    <input id="co-firstName" name="firstName" required maxlength="80" data-co-required>
                  </div>
                  <div class="co-fld">
                    <label for="co-lastName">Last Name</label>
                    <input id="co-lastName" name="lastName" maxlength="80">
                  </div>
                </div>
                <div class="co-row">
                  <div class="co-fld">
                    <label for="co-email">Email <span class="co-req">*</span></label>
                    <input id="co-email" name="email" type="email" required maxlength="200" placeholder="you@example.com" value="${email}" data-co-required>
                  </div>
                </div>
                <div class="co-row">
                  <div class="co-fld">
                    <label for="co-phone">Phone</label>
                    <input id="co-phone" name="phone" type="tel" maxlength="40" placeholder="Optional">
                  </div>
                </div>
                <div class="co-row">
                  <div class="co-fld">
                    <label for="co-state">State we ship to <span class="co-req">*</span></label>
                    <input id="co-state" name="state" required maxlength="40" autocapitalize="characters" placeholder="CT" aria-describedby="co-state-err" data-co-required data-co-state>
                    <p class="co-inline-error" id="co-state-err" data-co-state-error hidden>${STATE_ERROR}</p>
                  </div>
                </div>
                <p class="co-inline-error" data-co-error hidden>Please fill in the required fields marked above.</p>
              </section>

              <section class="co-step" data-co-pane="2" hidden>
                <h3 class="co-step-head">Pick your nail basics</h3>
                <div class="co-group">
                  <label class="co-group-label">Nail Shape</label>
                  <div class="co-pills">
                    ${SHAPES.map(
                      (s) => html`<label class="co-pill">
                        <input type="radio" name="shape" value="${s}">
                        <span>${s}</span>
                      </label>`
                    )}
                  </div>
                </div>
                <div class="co-group">
                  <label class="co-group-label">Nail Length</label>
                  <div class="co-pills">
                    ${LENGTHS.map(
                      (s) => html`<label class="co-pill">
                        <input type="radio" name="length" value="${s}">
                        <span>${s}</span>
                      </label>`
                    )}
                  </div>
                </div>
                <div class="co-group">
                  <label class="co-group-label">Do you know your nail sizes?</label>
                  <div class="co-pills">
                    ${sizePills(saved, 'co-pill')}
                  </div>
                  ${sizeBox(saved, 'co-hint')}
                </div>
                <div class="co-row co-row-2">
                  <div class="co-fld">
                    <label for="co-qty">How many sets?</label>
                    <select id="co-qty" name="quantity">
                      <option value="">Select…</option>
                      <option>1 set</option>
                      <option>2 sets</option>
                      <option>3 sets</option>
                      <option>4 sets</option>
                      <option>5+ sets</option>
                    </select>
                  </div>
                  <div class="co-fld">
                    <label for="co-deadline">Need them by?</label>
                    <input id="co-deadline" name="deadline" type="date">
                  </div>
                </div>
              </section>

              <section class="co-step" data-co-pane="3" hidden>
                <h3 class="co-step-head">Tell us about your design</h3>
                <div class="co-group">
                  <label class="co-group-label">What style are you going for?</label>
                  <div class="co-pills">
                    ${STYLES.map(
                      (s) => html`<label class="co-pill">
                        <input type="checkbox" name="styles" value="${s}">
                        <span>${s}</span>
                      </label>`
                    )}
                  </div>
                  <p class="co-hint">Select all that apply. If you chose "Other," you can describe or show us in the next step.</p>
                </div>
                <div class="co-group">
                  <label class="co-group-label">Preferred finish</label>
                  <div class="co-pills">
                    ${FINISHES.map(
                      (s) => html`<label class="co-pill">
                        <input type="checkbox" name="finishes" value="${s}">
                        <span>${s}</span>
                      </label>`
                    )}
                  </div>
                  <p class="co-hint">Select all that apply.</p>
                </div>
                <div class="co-group">
                  <label class="co-group-label">Same design on all fingers?</label>
                  <div class="co-pills" data-uniformity-group>
                    ${UNIFORMITY.map(
                      (s) => html`<label class="co-pill">
                        <input type="radio" name="uniformity" value="${s}" data-uniformity="${s}">
                        <span>${s}</span>
                      </label>`
                    )}
                  </div>
                </div>
                <div class="co-finger-builder" data-co-finger hidden>
                  <label class="co-group-label">What do you want on each finger?</label>
                  <p class="co-hint">Pick a color for each finger, then add any design details. Both hands will match unless you tell us otherwise.</p>
                  <div class="co-fingers">
                    ${FINGERS.map(
                      ([key, label]) => html`<div class="co-finger"><div class="co-finger-label">${label}</div><div class="co-nail" aria-hidden="true" data-cp-nail="${key}"></div><button type="button" class="cp-btn" data-cp-open="${key}" data-cp-name="${label.toLowerCase()}" hidden>Pick a color</button><input name="finger_${key}" maxlength="160" placeholder="${FINGER_PLACEHOLDERS[key]}"><input type="hidden" name="color_${key}" value=""></div>`
                    )}
                  </div>
                </div>
              </section>

              <section class="co-step" data-co-pane="4" hidden>
                <h3 class="co-step-head">Final touches</h3>
                <div class="co-row">
                  <div class="co-fld">
                    <label for="co-dream">Tell us about your dream design</label>
                    <textarea id="co-dream" name="dreamDesign" rows="4" maxlength="2000" placeholder="Colors you love, occasion, themes, vibes, or anything that helps us picture what you want. If you chose 'Other' for style, tell us more here. The more you share, the better we can make it yours."></textarea>
                  </div>
                </div>
                <div class="co-row">
                  <div class="co-fld">
                    <label>Inspiration photos (optional)</label>
                    <label class="co-upload" data-co-drop>
                      <span class="co-upload-text">Tap to add photos or <span class="co-upload-browse">browse</span></span>
                      <span class="co-upload-hint">${PHOTO_HINT}</span>
                      <input type="file" name="photos" multiple accept="${PHOTO_ACCEPT}" data-co-max="${MAX_PHOTOS}" data-co-max-bytes="${MAX_PHOTO_BYTES}" data-co-max-total="${MAX_TOTAL_BYTES}" data-co-files style="display:none;">
                    </label>
                    <div class="co-photo-tags" data-co-photo-tags></div>
                    <p class="co-inline-error" data-co-photo-skipped hidden>Some photos were left out. ${PHOTO_HINT}</p>
                  </div>
                </div>
                ${turnstileWidget(c.env.TURNSTILE_SITE_KEY)}
                <p class="co-inline-error" data-turnstile-error hidden>${errorMessage('bot_check')}</p>
              </section>

              <div class="co-nav">
                <button type="button" class="co-back" data-co-prev hidden>Back</button>
                <a class="co-back" href="/catalog" data-co-back-shop>Back to shop</a>
                <button type="button" class="co-next" data-co-next>Next</button>
                <button type="submit" class="co-next" data-co-submit hidden>Request My Quote</button>
              </div>
            </form>
            ${colorPicker()}
            ${stateLookupTag()}

            <script src="/js/custom-order.js" defer></script>
            <script src="/js/nail-sizes.js" defer></script>
            <script src="/js/color-math.js" defer></script>
            <script src="/js/color-picker.js" defer></script>
          </div>
        </section>`,
    })
  );
});

customOrder.get('/thanks', (c) =>
  c.html(
    Layout({
      c,
      title: 'Quote request received',
      description: 'Your custom order quote request has been received.',
      children: html`
        <section class="co-page">
          <div class="wrap co-form-wrap">
            <div class="co-confirm">
              <div class="co-confirm-check">
                <svg viewBox="0 0 32 32" width="30" height="30" fill="none" stroke="#F5F0E8" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M7 16.5l6 6 12-12"></path>
                </svg>
              </div>
              <h2 class="co-confirm-head">Quote Request Received!</h2>
              <p class="co-confirm-text">
                We're so excited to create something special just for you. We'll reply within 1 to 2 business days with a price for your set. No payment has been taken.
              </p>
              <p class="co-confirm-text">${TURNAROUND_LINE}</p>
              <p class="co-confirm-text co-studio-line">
                A copy of your quote request has been sent to our studio. ${NOT_CONFIRMED_LINE} ${CONFIRMATION_LINE}
              </p>
              <p class="co-confirm-text">
                In the meantime, check us out on
                <a class="co-confirm-link" href="https://www.instagram.com/fromourhandtoyours" target="_blank" rel="noopener noreferrer">Instagram</a>
                for inspiration.
              </p>
              <p class="co-signoff">With love,<br>From Our Hand To Yours</p>
            </div>
          </div>
        </section>`,
    })
  )
);

customOrder.post('/submit', requireAuthFrom('/custom-order'), async (c) => {
  // Rate limit by IP: 5 submissions per hour.
  const ip = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || 'unknown';
  const rl = await consume(c.env, { name: 'custom-order-ip', limit: 5, periodSec: 3600 }, ip).catch(() => null);
  if (rl && !rl.allowed) {
    return c.redirect('/custom-order?error=rate_limited', 303);
  }

  // parseBody() gives a field sent twice as its last value: right for single fields.
  const form = await c.req.parseBody();
  const get = (k: string) => String(form[k] ?? '').trim().slice(0, 2000);
  // Repeated fields (the styles and finishes checkboxes, the photos) are read with getAll,
  // as parseBody() keeps only the last one (#46).
  const fd = await c.req.formData();
  // The chosen options of a checkbox group, in the form's order; a value not in `options` is dropped.
  const getList = (k: string, options: string[]): string[] => {
    const chosen = new Set(fd.getAll(k));
    return options.filter((o) => chosen.has(o));
  };

  const firstName = get('firstName');
  const lastName = get('lastName');
  const email = get('email');
  const phone = get('phone');
  const state = stateCode(get('state'));
  const shape = get('shape');
  const length = get('length');
  const quantity = get('quantity');
  const deadline = get('deadline');
  const styles = getList('styles', STYLES);
  const finishes = getList('finishes', FINISHES);
  const uniformity = get('uniformity');
  const dreamDesign = get('dreamDesign');
  const fingers = {
    thumb: get('finger_thumb'),
    index: get('finger_index'),
    middle: get('finger_middle'),
    ring: get('finger_ring'),
    pinky: get('finger_pinky'),
  };
  // A color is kept only for "No, I want variety" and only as #RRGGBB; any other value is dropped,
  // never refusing the order (#43). Left out (undefined) when no finger has one.
  const fingerColors = readFingerColors(get, uniformity);
  const nailSizes = readSizesForm(get);

  if (!firstName || !email) {
    return c.redirect('/custom-order?error=missing_fields', 303);
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return c.redirect('/custom-order?error=invalid_email', 303);
  }
  if (state === null) {
    return c.redirect('/custom-order?error=invalid_state#co-form', 303);
  }
  // Bot check before anything is saved or emailed; #co-form lands on the inline alert.
  // Read whole: a token can be up to 2048 characters, past get()'s 2000 cut.
  if (!(await verifyTurnstile(c.env, String(form['cf-turnstile-response'] ?? ''), ip))) {
    return c.redirect('/custom-order?error=bot_check#co-form', 303);
  }

  const ref = 'FOTHY-CO-' + Math.random().toString(36).toUpperCase().slice(-6);

  // The photos within the limits are attached to the studio email (#49), and stored too
  // when the bucket is bound; one left out keeps its name and is listed as not attached.
  const photos = pickPhotos(fd.getAll('photos'));
  const bucket = c.env.ORDER_PHOTOS;
  if (bucket) await savePhotos(bucket, ref, photos);
  const photoNames = photos.map((p) => p.name);
  const attachments = photos.flatMap(({ file, type }, n) => (type ? [{ n, filename: attachmentName(ref, n, type), content: file }] : []));
  const attachedPhotos = attachments.map((a) => a.n);

  // Persist the brief so it shows up in /account, under the signed-in account (requireAuth).
  // nailSizes is left out (undefined) when the question was not answered.
  const brief = { firstName, lastName, email, phone, state, shape, length, nailSizes: nailSizes ?? undefined, quantity, deadline, styles, finishes, uniformity, fingers, fingerColors, dreamDesign, photoNames, attachedPhotos };
  try {
    await ensureCustomOrdersTable(c.env.DB);
    await c.env.DB.prepare(
      `INSERT INTO custom_orders (id, user_id, email, brief_json) VALUES (?, ?, ?, ?)`
    ).bind(ref, c.get('user_id')!, email.toLowerCase(), JSON.stringify(brief)).run();
  } catch (err) {
    console.warn('custom-order.persist.failed', err instanceof Error ? err.message : String(err));
  }
  // Sizes given are saved on the account for next time; "Send me all 24" never clears them.
  try {
    await saveAccountSizes(c.env.DB, c.get('user_id')!, nailSizes);
  } catch (err) {
    console.warn('custom-order.sizes.failed', err instanceof Error ? err.message : String(err));
  }

  const studioParams: StudioEmailParams = {
    ref, firstName, lastName, email, phone, state,
    shape, length, sizes: sizesLine(nailSizes), quantity, deadline,
    styles, finishes, uniformity, fingers, fingerColors, dreamDesign, photoNames, attachedPhotos,
    ordersPage: bucket ? `${c.env.SITE_ORIGIN}/admin/orders` : undefined,
  };
  const studioMail = { to: STUDIO_EMAIL, subject: `New custom order quote request: ${firstName} ${lastName} (${ref})`, replyTo: email };
  // A send with the photos that fails is sent once more without them, saying so, so the
  // order still reaches the studio; the saved brief then drops its "attached" mark.
  const sendStudio = async () => {
    if (attachments.length === 0) return sendEmail(c.env, { ...studioMail, html: buildStudioEmail(studioParams) });
    const res = await sendEmail(c.env, { ...studioMail, html: buildStudioEmail(studioParams), attachments });
    if (res.ok) return res;
    console.warn('custom-order.attachments.failed', res.error);
    try {
      await c.env.DB.prepare(`UPDATE custom_orders SET brief_json = ? WHERE id = ?`)
        .bind(JSON.stringify({ ...brief, attachedPhotos: [] }), ref).run();
    } catch (err) {
      console.warn('custom-order.persist.failed', err instanceof Error ? err.message : String(err));
    }
    return sendEmail(c.env, { ...studioMail, html: buildStudioEmail({ ...studioParams, attachedPhotos: [], attachFailed: true }) });
  };
  const customerMail = customerThankYouEmail({ firstName, ref });

  // Fire both, don't block on the second.
  c.executionCtx.waitUntil(
    Promise.all([
      sendStudio(),
      sendEmail(c.env, { to: email, ...customerMail }),
    ]).catch((err) => console.warn('custom-order.email.failed', err instanceof Error ? err.message : String(err)))
  );
  // Phone alert beside the emails; shape and length only when they are form options.
  c.executionCtx.waitUntil(
    sendStudioAlert(c.env, {
      title: 'Quote request',
      message: `${alertFirstName(firstName) || 'A customer'} asked for a quote. Ref ${ref}. Shape: ${SHAPES.includes(shape) ? shape : 'not given'}. Length: ${LENGTHS.includes(length) ? length : 'not given'}.`,
      url: `${c.env.SITE_ORIGIN}/admin/orders`,
      urlTitle: 'Open orders',
    })
  );

  return c.redirect('/custom-order/thanks', 303);
});

function errorMessage(code: string): string {
  switch (code) {
    case 'missing_fields': return 'Please fill in your first name and email.';
    case 'invalid_email': return 'Please enter a valid email address.';
    case 'invalid_state': return STATE_ERROR;
    case 'rate_limited': return 'Whoa, too many submissions. Please try again in an hour or email us directly at ' + STUDIO_EMAIL + '.';
    case 'bot_check': return 'We could not confirm this came from a person. Please complete the security check on the last step, then submit again.';
    default: return 'Something went wrong. Please try again.';
  }
}

type FingerColors = Partial<Record<(typeof FINGERS)[number][0], string>>;

/**
 * The form's `color_<finger>` fields: a #RRGGBB code for each finger that has one, only when the
 * answer is "No, I want variety" (the only answer that shows the fingers); undefined when none.
 */
function readFingerColors(get: (k: string) => string, uniformity: string): FingerColors | undefined {
  if (uniformity !== UNIFORMITY[1]) return undefined;
  const colors: FingerColors = {};
  for (const [k] of FINGERS) {
    const color = fingerColor(get(`color_${k}`));
    if (color) colors[k] = color;
  }
  return Object.keys(colors).length > 0 ? colors : undefined;
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

interface StudioEmailParams {
  ref: string;
  firstName: string; lastName: string; email: string; phone: string;
  /** The 2-letter ship-to state (stateCode). */
  state: string;
  shape: string; length: string; quantity: string; deadline: string;
  /** sizesLine of the answer: '' (no row) when the question was not answered. */
  sizes: string;
  styles: string[]; finishes: string[]; uniformity: string;
  fingers: { thumb: string; index: string; middle: string; ring: string; pinky: string };
  /** readFingerColors' answer: undefined, or a #RRGGBB code for each finger with a color. */
  fingerColors?: FingerColors;
  dreamDesign: string;
  /** The customer's own file names, in the order sent. */
  photoNames: string[];
  /** The places in photoNames attached to this email. */
  attachedPhotos: number[];
  /** Set on the second send, after the one with the photos attached failed. */
  attachFailed?: boolean;
  /** The orders page that shows the saved photos; unset when no bucket is bound. */
  ordersPage?: string;
}

/** The "Inspiration photos" box: each name, marked when not attached, the attached count and what to do about the rest. */
function photosBox(p: StudioEmailParams): string {
  const n = p.photoNames.length;
  if (n === 0) return '';
  const attached = new Set(p.attachedPhotos);
  const note = (text: string) => `<p style="margin:8px 0 0;font-size:12px;color:#5a7a68;font-style:italic;">${text}</p>`;
  const items = p.photoNames.map((name, i) => `<li>${esc(name)}${attached.has(i) ? '' : ' (not attached)'}</li>`).join('');
  return `<div style="margin-top:14px;padding:14px;background:#F5F0E8;border-radius:8px;"><strong style="font-size:13px;color:#5a7a68;">Inspiration photos</strong><ul style="margin:8px 0 0;padding-left:18px;color:#2c4a38;font-size:14px;">${items}</ul>`
    + (p.attachFailed ? note('The photos could not be attached to this email.') : '')
    + note(`${attached.size} of ${n} ${n === 1 ? 'photo is' : 'photos are'} attached to this email.`)
    + (attached.size < n ? note(`Ask ${esc(p.firstName)} to reply with the images not attached.`) : '')
    + (p.ordersPage ? note(`See the saved photos on the <a href="${esc(p.ordersPage)}" style="color:#2c4a38;">orders page</a>.`) : '')
    + '</div>';
}

function buildStudioEmail(p: StudioEmailParams): string {
  /** A row whose value cell is the given HTML, already escaped. */
  const rowHtml = (label: string, cell: string) =>
    `<tr><td style="padding:6px 12px 6px 0;color:#5a7a68;font-size:13px;width:140px;vertical-align:top;">${esc(label)}</td><td style="padding:6px 0;color:#2c4a38;font-size:14px;">${cell}</td></tr>`;
  const row = (label: string, value: string) => (value ? rowHtml(label, esc(value)) : '');
  const listRow = (label: string, vals: string[]) =>
    vals.length > 0 ? row(label, vals.join(', ')) : '';
  // A finger with a color shows its swatch, code and text; one with none, its text alone as before #43.
  // The code is fingerColor's #RRGGBB, so it is safe in the style attribute.
  const fingerRows = FINGERS.map(([k]) => {
    const color = p.fingerColors?.[k];
    if (!color) return row(`Finger · ${k}`, p.fingers[k]);
    const swatch = `<span style="display:inline-block;width:14px;height:14px;border-radius:3px;border:1px solid #b8d4c4;background:${color};vertical-align:middle;"></span>`;
    return rowHtml(`Finger · ${k}`, `${swatch} ${color}${p.fingers[k] ? ` ${esc(p.fingers[k])}` : ''}`);
  }).join('');

  return `<!DOCTYPE html><html><body style="font-family:Helvetica,Arial,sans-serif;color:#2c4a38;background:#F5F0E8;padding:24px;">
    <table style="max-width:640px;margin:0 auto;background:#fefdfb;border-radius:12px;padding:32px;border:1px solid #b8d4c4;">
      <tr><td>
        <h1 style="font-family:Georgia,serif;font-size:22px;margin:0 0 8px;color:#2c4a38;">New custom order quote request</h1>
        <p style="font-size:13px;color:#5a7a68;margin:0 0 8px;">Reference: <strong>${esc(p.ref)}</strong></p>
        <p style="font-size:13px;color:#5a7a68;margin:0 0 20px;">No payment was taken. Please reply within 1 to 2 business days with a price for this set.</p>
        <table style="width:100%;border-collapse:collapse;">
          ${row('Name', `${p.firstName} ${p.lastName}`)}
          ${row('Email', p.email)}
          ${row('Phone', p.phone)}
          ${row('State we ship to', p.state)}
          ${row('Shape', p.shape)}
          ${row('Length', p.length)}
          ${row('Nail sizes', p.sizes)}
          ${row('Quantity', p.quantity)}
          ${row('Need by', p.deadline)}
          ${listRow('Styles', p.styles)}
          ${listRow('Finishes', p.finishes)}
          ${row('Uniformity', p.uniformity)}
          ${fingerRows}
        </table>
        ${p.dreamDesign ? `<div style="margin-top:20px;padding:14px;background:#F5F0E8;border-radius:8px;"><strong style="font-size:13px;color:#5a7a68;">Dream design</strong><p style="margin:8px 0 0;color:#2c4a38;white-space:pre-wrap;">${esc(p.dreamDesign)}</p></div>` : ''}
        ${photosBox(p)}
        <p style="margin-top:24px;font-size:13px;color:#5a7a68;">Reply directly to this email to reach ${esc(p.firstName)}.</p>
      </td></tr>
    </table>
  </body></html>`;
}

/**
 * The customer's email right after the form, in the owner's approved wording (#26, email 1),
 * word for word: nothing is added to it.
 */
function customerThankYouEmail(p: { firstName: string; ref: string }): { subject: string; html: string; text: string } {
  const subject = 'Thank you for your custom order request';
  const lines = [
    `Hi ${p.firstName},`,
    'Thank you for your custom order request! We are so excited to look at your design.',
    `${NOT_CONFIRMED_LINE} Each custom set is made by hand, so we first check that we can make your design in time for you. ${CONFIRMATION_LINE}`,
    'Custom orders have different turnaround times based on how detailed the design is.',
    `No payment has been taken. Your request number is ${p.ref}.`,
  ];
  return {
    subject,
    // No heading: the approved body starts at "Hi [First name],".
    html: buyerEmailHtml('', lines.map((l) => `<p style="${P_STYLE}">${escapeHtml(l)}</p>`).join('\n        ')),
    text: [...lines, SIGN_OFF_TEXT].join('\n'),
  };
}

export default customOrder;
