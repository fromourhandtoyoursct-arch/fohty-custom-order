// The shop cart's Square payment link after createCheckoutLink was split so the style
// quiz can reuse its Square call (createPaymentLink, issue #5): the cart's body and its
// checkout_attempts claim row are what they were, over the in-memory D1.
import '../scripts/ts-hooks.mjs';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { memoryDb } from './helpers/memory-db.ts';
import type { Cart, Env, HydratedCart } from '../src/types.ts';

// Imported after the hooks: a static import would resolve checkout.ts's extensionless imports first.
const { createCheckoutLink, createPaymentLink } = await import('../src/lib/checkout.ts');
const { saveCartGift, loadAttemptGift } = await import('../src/lib/cart-gift.ts');

const realFetch = globalThis.fetch;
const realLog = console.log;
const realWarn = console.warn;
after(() => {
  globalThis.fetch = realFetch;
  console.log = realLog;
  console.warn = realWarn;
});

/** A Connecticut ship-to address, as POST /checkout passes it: the tax helper reads its state. */
const CT_ADDRESS = { first_name: 'Ana', last_name: 'B', address_line_1: '12 Elm St', locality: 'Hartford', administrative_district_level_1: 'CT', postal_code: '06103' };

// Catches: the split dropping the cart's catalog lines or shipping line, the wrong cart id sent
// to Square, or not recording the link; and (#50) a CT bag without the CT tax at order scope or
// with Square's own tax rules on.
test('createCheckoutLink: catalog lines plus shipping, cart metadata, link recorded under the cart', async () => {
  const bodies: Record<string, any>[] = [];
  console.log = () => {};
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return Response.json({ payment_link: { id: 'PL9', url: 'https://square.link/u/PL9', order_id: 'ORD9', created_at: 'now' } });
  }) as typeof fetch;
  const { sql, db } = memoryDb();
  const env = { DB: db, SITE_ORIGIN: 'https://example.test', SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't', SQUARE_LOCATION_ID: 'L1', SQUARE_CT_TAX_ID: 'TAX-CT' } as unknown as Env;
  const cart: Cart = { id: 'cart1', items: [], version: 3, created_at: 0, updated_at: 0 };
  const line = { variation_id: 'VAR1', qty: 2, item_id: 'I1', item_name: 'Set', variation_name: 'M', unit_price_cents: 2500, currency: 'USD', image_url: null, line_subtotal_cents: 5000, available: true };
  const hydrated = { id: 'cart1', version: 3, lines: [line], subtotal_cents: 5000, currency: 'USD', any_unavailable: false } as HydratedCart;

  const res = await createCheckoutLink(env, cart, hydrated, { shippingMethod: 'rush', buyerAddress: CT_ADDRESS });

  assert.equal(res.paymentLinkUrl, 'https://square.link/u/PL9');
  const order = bodies[0].order;
  assert.deepEqual(order.line_items, [
    // #51: the item id rides on the line, so the paid thank-you can read its Ready to ship switch.
    { catalog_object_id: 'VAR1', quantity: '2', metadata: { fothy_item_id: 'I1' } },
    { name: 'Rush Shipping', quantity: '1', base_price_money: { amount: 1499, currency: 'USD' } },
  ]);
  assert.equal(order.metadata.fothy_cart_id, 'cart1');
  // #25: a bag with no gift details must not be flagged as a gift order.
  assert.equal(order.metadata.fothy_gift, undefined, 'no fothy_gift for a bag without gift details');
  assert.deepEqual(order.taxes, [{ catalog_object_id: 'TAX-CT', scope: 'ORDER' }]);
  assert.deepEqual(order.pricing_options, { auto_apply_taxes: false });
  // tax_state (#50 D6): the state the tax used, kept with the attempt for the paid-order state check.
  const row = sql.prepare(`SELECT cart_id, cart_version, status, square_order_id, tax_state FROM checkout_attempts`).get();
  assert.deepEqual({ ...row }, { cart_id: 'cart1', cart_version: 3, status: 'created', square_order_id: 'ORD9', tax_state: 'CT' });
});

// Catches (#45 D1): a guest checkout that typed an address turning Square's address form
// off, so the order reaches Square DIGITAL with no shipping address (prefill alone sets none).
test('createCheckoutLink: a guest with an address still gets Square\'s address form, prefilled', async () => {
  const bodies: Record<string, any>[] = [];
  console.log = () => {};
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return Response.json({ payment_link: { id: 'PL8', url: 'https://square.link/u/PL8', order_id: 'ORD8', created_at: 'now' } });
  }) as typeof fetch;
  const { db } = memoryDb();
  const env = { DB: db, SITE_ORIGIN: 'https://example.test', SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't', SQUARE_LOCATION_ID: 'L1', SQUARE_CT_TAX_ID: 'TAX-CT' } as unknown as Env;
  const cart: Cart = { id: 'cartA', items: [], version: 1, created_at: 0, updated_at: 0 };
  const line = { variation_id: 'VAR1', qty: 1, item_id: 'I1', item_name: 'Set', variation_name: 'M', unit_price_cents: 2500, currency: 'USD', image_url: null, line_subtotal_cents: 2500, available: true };
  const hydrated = { id: 'cartA', version: 1, lines: [line], subtotal_cents: 2500, currency: 'USD', any_unavailable: false } as HydratedCart;
  const buyerAddress = { first_name: 'Ana', last_name: 'B', address_line_1: '12 Elm St', locality: 'Hartford', administrative_district_level_1: 'CT', postal_code: '06103' };

  await createCheckoutLink(env, cart, hydrated, { buyerEmail: 'ana@example.test', shippingMethod: 'standard', buyerAddress });

  assert.equal(bodies[0].checkout_options.ask_for_shipping_address, true);
  assert.deepEqual(bodies[0].pre_populated_data, { buyer_email: 'ana@example.test', buyer_address: { ...buyerAddress, country: 'US' } });
});

// Catches: the "Checkout is being processed" message, read by a buyer whose second
// tab finds the first tab's claim still fresh, getting its em dash back.
test('createPaymentLink: a checkout another tab is still claiming shows a message with no em dash', async () => {
  const { sql, db } = memoryDb();
  sql.prepare(`INSERT INTO checkout_attempts (idempotency_key, cart_id, cart_version, status) VALUES ('k1', 'cart3', 1, 'claiming')`).run();
  globalThis.fetch = (async () => { throw new Error('Square must not be called while another tab holds the claim'); }) as typeof fetch;
  const env = { DB: db, SITE_ORIGIN: 'https://example.test' } as unknown as Env;
  const opts = { idempotencyKey: 'k1', cartId: 'cart3', cartVersion: 1, lineItems: [], currency: 'USD' };
  await assert.rejects(createPaymentLink(env, opts), (err: Error) => {
    assert.equal(err.message, 'Checkout is being processed. Please try again in a moment.');
    return true;
  });
});

// Issue #9: catches the message a buyer reads when Square refuses the link carrying an em dash.
test('createCheckoutLink: a Square error the shop does not map shows a message with no em dash', async () => {
  console.log = () => {};
  globalThis.fetch = (async () => Response.json({ errors: [{ category: 'INVALID_REQUEST_ERROR', code: 'BAD_REQUEST' }] }, { status: 400 })) as typeof fetch;
  const { db } = memoryDb();
  const env = { DB: db, SITE_ORIGIN: 'https://example.test', SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't', SQUARE_LOCATION_ID: 'L1', SQUARE_CT_TAX_ID: 'TAX-CT' } as unknown as Env;
  const cart: Cart = { id: 'cart2', items: [], version: 1, created_at: 0, updated_at: 0 };
  const line = { variation_id: 'VAR1', qty: 1, item_id: 'I1', item_name: 'Set', variation_name: 'M', unit_price_cents: 2500, currency: 'USD', image_url: null, line_subtotal_cents: 2500, available: true };
  const hydrated = { id: 'cart2', version: 1, lines: [line], subtotal_cents: 2500, currency: 'USD', any_unavailable: false } as HydratedCart;

  await assert.rejects(createCheckoutLink(env, cart, hydrated, { shippingMethod: 'standard', buyerAddress: CT_ADDRESS }), (err: Error) => {
    assert.match(err.message, /^Something went wrong creating your payment link\. Please try again\. If it keeps happening/);
    assert.ok(!err.message.includes('—'), err.message);
    return true;
  });
});

// #25 slice 1. Catches: a gift bag's Square order without fothy_gift (the payment event
// could not find the gift), the recipient's or buyer's name or email leaking into Square
// metadata, the gift details not frozen on the checkout attempt, a later bag edit
// rewriting the frozen copy of a paid order, or a gift edit reusing the old link and attempt.
test('createCheckoutLink: a gift bag sets fothy_gift only, freezes its details on the attempt, and a later edit leaves that copy', async () => {
  const bodies: Record<string, any>[] = [];
  console.log = () => {};
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    const n = bodies.length;
    return Response.json({ payment_link: { id: `PLG${n}`, url: `https://square.link/u/PLG${n}`, order_id: `ORDG${n}`, created_at: 'now' } });
  }) as typeof fetch;
  const { db } = memoryDb();
  const env = { DB: db, SITE_ORIGIN: 'https://example.test', SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't', SQUARE_LOCATION_ID: 'L1', SQUARE_CT_TAX_ID: 'TAX-CT' } as unknown as Env;
  const cart: Cart = { id: 'cartG', items: [], version: 2, created_at: 0, updated_at: 0 };
  const line = { variation_id: 'VAR1', qty: 1, item_id: 'I1', item_name: 'Set', variation_name: 'M', unit_price_cents: 2500, currency: 'USD', image_url: null, line_subtotal_cents: 2500, available: true };
  const hydrated = { id: 'cartG', version: 2, lines: [line], subtotal_cents: 2500, currency: 'USD', any_unavailable: false } as HydratedCart;
  const gift = { sender_name: 'Sam Lee', recipient_name: 'Dana Fox', recipient_email: 'dana@example.test', deliver_on: '2027-01-05', gift_message: 'Happy birthday, Dana!' };
  await saveCartGift(db, 'cartG', gift);

  const first = await createCheckoutLink(env, cart, hydrated, { shippingMethod: 'standard', buyerAddress: CT_ADDRESS });

  const metadata = bodies[0].order.metadata;
  assert.equal(metadata.fothy_gift, '1');
  const metaText = JSON.stringify(metadata);
  for (const secret of ['Dana', 'Fox', 'dana@example.test', 'Sam', 'Happy birthday']) {
    assert.ok(!metaText.includes(secret), `metadata must not carry "${secret}": ${metaText}`);
  }
  assert.deepEqual({ ...(await loadAttemptGift(db, first.idempotencyKey)) }, gift);

  const edited = { ...gift, recipient_name: 'Robin Ash', recipient_email: 'robin@example.test', deliver_on: null };
  await saveCartGift(db, 'cartG', edited);
  assert.deepEqual({ ...(await loadAttemptGift(db, first.idempotencyKey)) }, gift, 'the bag edit leaves the frozen copy');

  const second = await createCheckoutLink(env, cart, hydrated, { shippingMethod: 'standard', buyerAddress: CT_ADDRESS });
  assert.equal(second.reused, false, 'a gift edit makes a new payment link');
  assert.notEqual(second.idempotencyKey, first.idempotencyKey);
  assert.deepEqual({ ...(await loadAttemptGift(db, second.idempotencyKey)) }, edited);
  assert.deepEqual({ ...(await loadAttemptGift(db, first.idempotencyKey)) }, gift);
});

/** One bag line, its link bodies, the attempt rows and the warn lines, for the tax cases (#50). */
async function taxCase(taxId: string, buyerAddress?: typeof CT_ADDRESS) {
  const bodies: Record<string, any>[] = [];
  const warned: unknown[][] = [];
  console.log = () => {};
  console.warn = (...args: unknown[]) => { warned.push(args); };
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return Response.json({ payment_link: { id: 'PLT', url: 'https://square.link/u/PLT', order_id: 'ORDT', created_at: 'now' } });
  }) as typeof fetch;
  const { sql, db } = memoryDb();
  const env = { DB: db, SITE_ORIGIN: 'https://example.test', SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't', SQUARE_LOCATION_ID: 'L1', SQUARE_CT_TAX_ID: taxId } as unknown as Env;
  const cart: Cart = { id: 'cartT', items: [], version: 1, created_at: 0, updated_at: 0 };
  const line = { variation_id: 'VAR1', qty: 1, item_id: 'I1', item_name: 'Set', variation_name: 'M', unit_price_cents: 2500, currency: 'USD', image_url: null, line_subtotal_cents: 2500, available: true };
  const hydrated = { id: 'cartT', version: 1, lines: [line], subtotal_cents: 2500, currency: 'USD', any_unavailable: false } as HydratedCart;
  const result = createCheckoutLink(env, cart, hydrated, { shippingMethod: 'standard', buyerAddress });
  return { result, bodies, warned, statuses: () => sql.prepare(`SELECT status FROM checkout_attempts`).all().map((r) => r.status) };
}

/** The existing payment error, a checkout.tax.failed log line, no Square call and the attempt failed. */
async function assertTaxRefused(c: Awaited<ReturnType<typeof taxCase>>, reason: RegExp) {
  await assert.rejects(c.result, (err: Error & { code?: string }) => {
    assert.equal(err.code, 'square_failure');
    assert.match(err.message, /^Something went wrong creating your payment link\. Please try again\./);
    return true;
  });
  assert.equal(c.bodies.length, 0, 'Square is not called');
  assert.deepEqual(c.statuses(), ['failed']);
  assert.ok(c.warned.some(([tag, data]) => tag === 'checkout.tax.failed' && reason.test(JSON.stringify(data))), JSON.stringify(c.warned));
}

// Catches (#50): a New York bag charged the CT tax, or taxed by Square's own location rules.
test('createCheckoutLink: a New York bag carries no tax, Square\'s tax rules off', async () => {
  const c = await taxCase('TAX-CT', { ...CT_ADDRESS, locality: 'Albany', administrative_district_level_1: 'NY', postal_code: '12207' });
  await c.result;
  assert.equal(c.bodies[0].order.taxes, undefined);
  assert.deepEqual(c.bodies[0].order.pricing_options, { auto_apply_taxes: false });
});

// Catches (#50): an empty SQUARE_CT_TAX_ID making a CT link with no tax, silently.
test('createCheckoutLink: SQUARE_CT_TAX_ID empty fails with the payment error and a log line', async () => {
  await assertTaxRefused(await taxCase('', CT_ADDRESS), /SQUARE_CT_TAX_ID is empty/);
});

// Catches (#50): a bag with no ship-to state getting a link with a guessed tax, silently.
test('createCheckoutLink: no ship-to state fails with the payment error and a log line', async () => {
  await assertTaxRefused(await taxCase('TAX-CT', { ...CT_ADDRESS, administrative_district_level_1: '' }), /no ship-to state/);
});

// Catches (#50): a buyer who corrects the street, state or email getting the first link again,
// prefilled with the old address and taxed by the old state; and the same details twice no
// longer reusing the first link.
test('createCheckoutLink: a corrected street, state or email makes a new link with the new values; unchanged details reuse it', async () => {
  const bodies: Record<string, any>[] = [];
  console.log = () => {};
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    const n = bodies.length;
    return Response.json({ payment_link: { id: `PLB${n}`, url: `https://square.link/u/PLB${n}`, order_id: `ORDB${n}`, created_at: 'now' } });
  }) as typeof fetch;
  const { db } = memoryDb();
  const env = { DB: db, SITE_ORIGIN: 'https://example.test', SQUARE_API_BASE: 'https://square.test', SQUARE_VERSION: 'v', SQUARE_ACCESS_TOKEN: 't', SQUARE_LOCATION_ID: 'L1', SQUARE_CT_TAX_ID: 'TAX-CT' } as unknown as Env;
  const cart: Cart = { id: 'cartB', items: [], version: 1, created_at: 0, updated_at: 0 };
  const line = { variation_id: 'VAR1', qty: 1, item_id: 'I1', item_name: 'Set', variation_name: 'M', unit_price_cents: 2500, currency: 'USD', image_url: null, line_subtotal_cents: 2500, available: true };
  const hydrated = { id: 'cartB', version: 1, lines: [line], subtotal_cents: 2500, currency: 'USD', any_unavailable: false } as HydratedCart;
  const link = (buyerEmail: string, buyerAddress: typeof CT_ADDRESS) =>
    createCheckoutLink(env, cart, hydrated, { buyerEmail, shippingMethod: 'standard', buyerAddress });

  const first = await link('ana@example.test', CT_ADDRESS);
  const again = await link('ana@example.test', { ...CT_ADDRESS });
  assert.equal(again.reused, true);
  assert.equal(again.paymentLinkUrl, first.paymentLinkUrl);
  assert.equal(bodies.length, 1, 'the same details call Square once');

  const street = { ...CT_ADDRESS, address_line_1: '40 Oak Ave' };
  const byStreet = await link('ana@example.test', street);
  assert.equal(byStreet.reused, false);
  assert.notEqual(byStreet.paymentLinkUrl, first.paymentLinkUrl);
  assert.equal(bodies[1].pre_populated_data.buyer_address.address_line_1, '40 Oak Ave');

  const colorado = { ...street, locality: 'Denver', administrative_district_level_1: 'CO', postal_code: '80202' };
  const byState = await link('ana@example.test', colorado);
  assert.equal(byState.reused, false);
  assert.equal(bodies[2].pre_populated_data.buyer_address.administrative_district_level_1, 'CO');
  assert.equal(bodies[2].order.taxes, undefined, 'the Colorado link carries no CT tax');

  const byEmail = await link('ana.b@example.test', colorado);
  assert.equal(byEmail.reused, false);
  assert.equal(bodies[3].pre_populated_data.buyer_email, 'ana.b@example.test');

  assert.equal(new Set([first, byStreet, byState, byEmail].map((r) => r.paymentLinkUrl)).size, 4);
});
