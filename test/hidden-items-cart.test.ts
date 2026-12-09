// Issue #10: checkout re-reads each bag line from Square, where the in-person merch
// consult is still ecom VISIBLE, so a bag holding its variation (an old bag or a direct
// /cart/add) would be charged. hydrateCartForCheckout is called with Square's
// catalog object endpoint stubbed on globalThis.fetch.
import '../scripts/ts-hooks.mjs';
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Cart, Env } from '../src/types.ts';

const { hydrateCartForCheckout } = await import('../src/lib/cart.ts');

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Square's answer for variation `<item>-v`: a sellable $35 variation of a VISIBLE item. */
function stubSquare() {
  globalThis.fetch = (async (url: string) => {
    const varId = new URL(url).pathname.split('/').pop() ?? '';
    const itemId = varId.replace(/-v$/, '');
    return new Response(JSON.stringify({
      object: {
        type: 'ITEM_VARIATION', id: varId, present_at_all_locations: true,
        item_variation_data: { item_id: itemId, name: 'Set', pricing_type: 'FIXED_PRICING', price_money: { amount: 3500, currency: 'USD' } },
      },
      related_objects: [{ type: 'ITEM', id: itemId, item_data: { name: itemId, ecom_visibility: 'VISIBLE' } }],
    }), { status: 200 });
  }) as typeof fetch;
}

const cart: Cart = {
  id: 'cartid_0123456789abcdef', version: 1, created_at: 0, updated_at: 0,
  items: [{ variation_id: 'CONSULT-v', qty: 1, added_at: 0 }, { variation_id: 'GOLD-v', qty: 1, added_at: 0 }],
};
const env = { SQUARE_API_BASE: 'https://square.test', SQUARE_LOCATION_ID: 'L1', HIDDEN_ITEM_IDS: 'CONSULT' } as Env;

test('checkout refuses a bag line whose Square item is on HIDDEN_ITEM_IDS and keeps the other sets', async () => {
  stubSquare();
  const out = await hydrateCartForCheckout(env, cart);
  const byVar = Object.fromEntries(out.lines.map((l) => [l.variation_id, l]));
  assert.equal(byVar['CONSULT-v'].available, false, 'CONSULT-v with HIDDEN_ITEM_IDS=CONSULT');
  assert.equal(byVar['GOLD-v'].available, true, 'GOLD-v with HIDDEN_ITEM_IDS=CONSULT');
  assert.equal(out.any_unavailable, true);
  assert.equal(out.subtotal_cents, 3500);
});
