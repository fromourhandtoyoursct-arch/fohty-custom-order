// #25 slice 3: the "This is a gift" checkbox and fields on /cart (POST /cart/gift saves, refuses
// inline or clears them) and the gift summary line on /checkout. Before the change neither page
// had a gift field. The .tsx routes use extensionless imports Node cannot load, so each is
// bundled once with esbuild (as test/cart-shipping.test.ts does) and driven with app.request(),
// over the in-memory D1 with the real migrations.
import '../scripts/ts-hooks.mjs';
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';
import { memoryDb } from './helpers/memory-db.ts';

const { loadCartGift, saveCartGift } = await import('../src/lib/cart-gift.ts');
const { INVALID_EMAIL } = await import('../src/lib/email.ts');

type App = { request: (path: string, init: RequestInit, env: object, ctx: object) => Promise<Response> };
let cartApp: App;
let checkoutApp: App;

const { db } = memoryDb();
/** One $29.99 item in the catalog cache, and that item in every bag. */
const CATALOG = {
  schemaVersion: 2, version: 1, fetchedAt: Date.now(), categories: [], imageById: {},
  items: [{
    id: 'I1', name: 'Ruby Set', imageIds: [], categoryIds: [], isArchived: false, updatedAt: '', ecomVisible: true,
    variations: [{ id: 'V1', itemId: 'I1', name: 'Medium', priceCents: 2999, currency: 'USD', ordinal: 0 }],
  }],
};
const ENV = {
  CACHE: {
    get: async (k: string) => (k === 'catalog:current' ? CATALOG
      : k.startsWith('cart:') ? { id: k.slice(5), version: 1, created_at: 0, updated_at: 0, items: [{ variation_id: 'V1', qty: 1, added_at: 0 }] }
      : null),
    put: async () => {},
  },
  DB: db, EMAIL_FROM_NAME: 'Fothy', SITE_ORIGIN: 'https://example.test',
};
const CTX = { waitUntil: () => {}, passThroughOnException: () => {} };

async function bundle(entry: string): Promise<App> {
  const out = await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' });
  return (await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`)).default as App;
}

before(async () => {
  cartApp = await bundle('src/routes/cart.tsx');
  checkoutApp = await bundle('src/routes/checkout.tsx');
});

/** Each test has its own bag so the shared D1 carries nothing from one test to the next. */
const cookie = (cartId: string) => `__Host-cart=${cartId}`;

/** The page as the buyer reads it: the route escapes ' and " in the text it interpolates. */
const readable = (s: string) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');

async function bagPage(cartId: string): Promise<string> {
  const res = await cartApp.request('/', { headers: { Cookie: cookie(cartId), Accept: 'text/html' } }, ENV, CTX);
  assert.equal(res.status, 200, 'GET /cart');
  return readable(await res.text());
}

async function checkoutPage(cartId: string): Promise<string> {
  const res = await checkoutApp.request('/?mode=guest', { headers: { Cookie: cookie(cartId), Accept: 'text/html' } }, ENV, CTX);
  assert.equal(res.status, 200, 'GET /checkout?mode=guest');
  return readable(await res.text());
}

const VALID = { mode: 'guest', is_gift: '1', sender_name: 'Sam Lee', recipient_name: 'Dana Fox', recipient_email: 'dana@example.test', deliver_on: '2099-01-05', message: 'Happy birthday, Dana!' };

function postGift(cartId: string, fields: Record<string, string>) {
  return cartApp.request('/gift', {
    method: 'POST',
    headers: { Cookie: cookie(cartId), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  }, ENV, CTX);
}

/** The bag page's gift block, from its wrapper to the end of its form. */
function giftBlock(page: string): string {
  const start = page.indexOf('<div class="subs-gift" id="cart-gift">');
  assert.ok(start >= 0, 'GET /cart has no gift block');
  return page.slice(start, page.indexOf('</form>', start));
}

// Catches: the bag page with no gift option, the box ticked by default, a field missing or
// mislabelled, the date hint missing, the checkout buttons not submitting the gift form (so the
// details would never be saved), an inline script the security headers block, or a class the
// stylesheet does not have (the owner's rule: reuse the gift form's classes, add none).
test('GET /cart with an item shows "This is a gift" unticked, the five labelled fields and the date hint', async () => {
  const page = await bagPage('cart_render_0123456789');
  const block = giftBlock(page);
  assert.match(block, /<label><input type="checkbox" name="is_gift" value="1" data-cart-gift-box> This is a gift<\/label>/, 'box present and unticked');
  const labels = [...block.matchAll(/<label for="[^"]+">([^<]+)<\/label>/g)].map((m) => m[1]);
  assert.deepEqual(labels, ['Your Name *', "Recipient's Name *", "Recipient's Email *", 'Send the gift email on', 'Personal Message']);
  assert.match(block, /id="cart-gift-date" name="deliver_on" type="date"[^>]*>\s*<p class="co-hint">Leave the date empty to send the gift email as soon as your order is paid\.<\/p>/);
  assert.match(block, /<form class="gift-inline-form" id="cart-gift-form" method="post" action="\/cart\/gift"/);
  assert.match(block, /<textarea id="cart-gift-msg" name="message" rows="3" maxlength="500">/);
  assert.match(page, /<button type="submit" form="cart-gift-form" name="mode" value="guest"[^>]*>Guest checkout · \$35\.98<\/button>/);
  assert.match(page, /<button type="submit" form="cart-gift-form" name="mode" value="signin"[^>]*>Sign in for faster checkout<\/button>/);

  const main = page.slice(page.indexOf('<main>'), page.indexOf('</main>'));
  const scripts = [...main.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
  assert.deepEqual(scripts, ['<script src="/js/cart.js" defer>'], 'only the external reveal script, no inline script');
  // No layout runs here, so the class reuse rule is read from the stylesheet itself.
  const css = readFileSync(new URL('../public/global.css', import.meta.url), 'utf8');
  for (const cls of new Set([...block.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(' ')))) {
    assert.ok(css.includes(`.${cls}`), `gift block class .${cls} is not in public/global.css`);
  }
});

// Catches: the bag's gift box shrinking and centering in the bag column (the .subs-gift auto
// margins), a line over the checkbox (the .gift-inline-form top border), the date hint in muted
// green on the dark box, or a fix that edits the shared rules and so changes /subscriptions.
// No layout runs here, so the rules are read from the stylesheet itself.
test('global.css: the bag gift box fills the column with no line, white hint; /subscriptions rules unchanged', () => {
  const css = readFileSync(new URL('../public/global.css', import.meta.url), 'utf8');
  const rule = (sel: string) => {
    const m = css.match(new RegExp(`\\n${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`));
    assert.ok(m, `no rule for ${sel} in public/global.css`);
    return m[1].replace(/\s+/g, ' ').trim();
  };
  assert.equal(rule('#cart-gift'), 'margin: 8px 0 0; max-width: none; width: 100%; box-sizing: border-box; padding: 18px 24px; border-radius: 12px;');
  assert.equal(rule('#cart-gift .gift-inline-form'), 'margin: 0; padding: 0; border: 0;');
  assert.equal(rule('#cart-gift [data-cart-gift-box]'), 'margin: 0 6px 0 0; vertical-align: middle;');
  assert.equal(rule('#cart-gift .co-hint'), 'color: #FFFFFF;');
  assert.match(rule('.subs-gift'), /margin: 32px auto; max-width: calc\(var\(--max\) - 96px\);/);
  assert.match(rule('.gift-inline-form'), /margin-top: 18px; padding-top: 18px; border-top: 1px solid rgba\(255, 255, 255, 0\.2\);/);
  assert.match(rule('.co-hint'), /color: #8aa898;/);
});

// Catches: the reveal script leaving the fields shown while the box is unticked, or hidden once ticked.
test('public/js/cart.js hides the gift fields while the box is unticked and shows them when ticked', () => {
  const listeners: Record<string, () => void> = {};
  const box = { checked: false, addEventListener: (t: string, fn: () => void) => { listeners[t] = fn; } };
  const fields = { style: { display: '' } };
  const document = { querySelector: (s: string) => (s === '[data-cart-gift-box]' ? box : s === '[data-cart-gift-fields]' ? fields : null) };
  runInNewContext(readFileSync(new URL('../public/js/cart.js', import.meta.url), 'utf8'), { document });
  assert.equal(fields.style.display, 'none', 'unticked on load');
  box.checked = true;
  listeners.change();
  assert.equal(fields.style.display, '', 'ticked');
});

// Catches: a ticked box with no Recipient's Email being saved, or refused with a redirect or a
// banner instead of the inline error on that field (red border, message under it), or the
// typed values being lost on the refusal.
test('POST /cart/gift ticked with no Recipient\'s Email: inline error on that field, nothing saved', async () => {
  const cartId = 'cart_noemail_0123456789';
  const res = await postGift(cartId, { ...VALID, recipient_email: '' });
  assert.equal(res.status, 400);
  const block = giftBlock(readable(await res.text()));
  assert.match(block, /<input id="cart-gift-remail" name="recipient_email" class="co-err" aria-invalid="true" aria-describedby="cart-gift-remail-err" autofocus type="email"/);
  assert.match(block, /<p class="co-inline-error" id="cart-gift-remail-err">Please enter the recipient's email\.<\/p>/);
  assert.equal((block.match(/co-inline-error/g) ?? []).length, 1, 'only the email field is refused');
  assert.match(block, /data-cart-gift-box checked/, 'box stays ticked');
  assert.match(block, /name="recipient_name"[^>]*value="Dana Fox"/, 'typed values kept');
  assert.equal(await loadCartGift(db, cartId), null);
});

// Catches (review E1): the bag's invalid-email error typing its own copy of the sentence rather
// than rendering the shared INVALID_EMAIL, so an edit to one leaves the other different.
test('POST /cart/gift ticked with a malformed Recipient\'s Email: the shared INVALID_EMAIL under that field', async () => {
  const cartId = 'cart_bademail_0123456789';
  const res = await postGift(cartId, { ...VALID, recipient_email: 'dana@example' });
  assert.equal(res.status, 400);
  const shown = giftBlock(readable(await res.text())).match(/<p class="co-inline-error" id="cart-gift-remail-err">([^<]*)<\/p>/)?.[1];
  assert.equal(shown, INVALID_EMAIL);
  assert.equal(await loadCartGift(db, cartId), null);
});

// Catches: a gift email date in the past being accepted (the gift run would send it at once,
// not on the day the buyer picked) or refused without the inline error on the date field.
test('POST /cart/gift ticked with a past date: inline error on the date field, nothing saved', async () => {
  const cartId = 'cart_pastdate_0123456789';
  const res = await postGift(cartId, { ...VALID, deliver_on: '2020-01-01' });
  assert.equal(res.status, 400);
  const block = giftBlock(readable(await res.text()));
  assert.match(block, /<input id="cart-gift-date" name="deliver_on" class="co-err" aria-invalid="true" aria-describedby="cart-gift-date-err" autofocus type="date" value="2020-01-01">/);
  assert.match(block, /<p class="co-inline-error" id="cart-gift-date-err">Please choose today or a later date\.<\/p>/);
  assert.equal(await loadCartGift(db, cartId), null);
});

// Catches: valid details not saved, the guest button not going on to checkout, or /checkout
// missing the summary line, its date, its link back to the bag, or the no-date wording.
test('POST /cart/gift valid: /checkout reads the gift summary with the date, then "right after payment" with no date', async () => {
  const cartId = 'cart_valid_0123456789';
  const res = await postGift(cartId, VALID);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/checkout?mode=guest');
  assert.deepEqual({ ...(await loadCartGift(db, cartId)) }, {
    sender_name: 'Sam Lee', recipient_name: 'Dana Fox', recipient_email: 'dana@example.test', deliver_on: '2099-01-05', gift_message: 'Happy birthday, Dana!',
  });
  assert.match(await checkoutPage(cartId), /<span>Gift for Dana Fox\. Gift email on January 5, 2099\.<\/span><a class="btn-link" href="\/cart#cart-gift">Change<\/a>/);

  assert.equal((await postGift(cartId, { ...VALID, deliver_on: '' })).status, 303);
  assert.match(await checkoutPage(cartId), /<span>Gift for Dana Fox\. Gift email right after payment\.<\/span><a class="btn-link" href="\/cart#cart-gift">Change<\/a>/);
  // The bag shows the saved details back, ticked, so "Change" edits them rather than starting over.
  assert.match(giftBlock(await bagPage(cartId)), /data-cart-gift-box checked[\s\S]*name="recipient_name"[^>]*value="Dana Fox"/);
});

// Catches: unticking the box leaving the saved details (the order would still be a gift) or
// the /checkout summary line still showing.
test('POST /cart/gift unticked after a saved gift: details gone, no summary on /checkout', async () => {
  const cartId = 'cart_untick_0123456789';
  await saveCartGift(db, cartId, { sender_name: 'Sam Lee', recipient_name: 'Dana Fox', recipient_email: 'dana@example.test', deliver_on: null, gift_message: '' });
  assert.match(await checkoutPage(cartId), /Gift for Dana Fox/, 'summary shows before unticking');
  const { is_gift: _ticked, ...unticked } = VALID;
  const res = await postGift(cartId, unticked);
  assert.equal(res.status, 303);
  assert.equal(await loadCartGift(db, cartId), null);
  const page = await checkoutPage(cartId);
  assert.doesNotMatch(page, /data-gift-summary|Gift for /);
});

// Catches: the fields being checked or saved while the box is unticked (with scripts off the
// fields are on the page, and a buyer who filled them then unticked must check out as today).
test('POST /cart/gift unticked with the fields filled, some invalid: nothing validated, nothing saved', async () => {
  const cartId = 'cart_unticked_0123456789';
  const res = await postGift(cartId, { mode: 'signin', sender_name: 'Sam Lee', recipient_name: 'Dana Fox', recipient_email: 'not-an-email', deliver_on: '2020-01-01', message: 'Hi' });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/login?return_to=%2Fcheckout%3Fmode%3Dsignin', 'signed out: on to sign in, as the old link went');
  assert.equal(await loadCartGift(db, cartId), null);
});
