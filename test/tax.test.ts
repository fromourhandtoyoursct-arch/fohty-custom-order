// orderTax (src/lib/tax.ts, #50): the tax part of the bag, quiz plan and custom order links.
import '../scripts/ts-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wranglerConfig } from './helpers/wrangler-config.ts';

const { orderTax } = await import('../src/lib/tax.ts');

// Catches: a Connecticut order without Square's CT tax on the whole order, or with Square's own rules on.
test('orderTax: CT (code or name) carries the tax id at order scope, auto_apply_taxes false', () => {
  const want = { taxes: [{ catalog_object_id: 'TAX-CT', scope: 'ORDER' }], pricing_options: { auto_apply_taxes: false } };
  assert.deepEqual(orderTax('TAX-CT', 'CT'), want);
  assert.deepEqual(orderTax('TAX-CT', 'connecticut'), want);
});

// Catches: another state charged Connecticut's tax.
test('orderTax: NY carries no taxes, auto_apply_taxes false', () => {
  assert.deepEqual(orderTax('TAX-CT', 'NY'), { pricing_options: { auto_apply_taxes: false } });
});

// Catches: a link made with a guessed tax when the tax id is unset or no state is known.
test('orderTax: an empty tax id or an unknown state throws', () => {
  assert.throws(() => orderTax('', 'CT'), /SQUARE_CT_TAX_ID is empty/);
  assert.throws(() => orderTax('TAX-CT', undefined), /no ship-to state/);
  assert.throws(() => orderTax('TAX-CT', 'Conn'), /no ship-to state/);
});

// Catches: the deployed Worker missing Square's "FOHTY" tax id, so every link would fail.
test('wrangler.jsonc sets SQUARE_CT_TAX_ID to Square\'s FOHTY tax', () => {
  assert.equal(wranglerConfig().vars.SQUARE_CT_TAX_ID, 'BD7KG5WGPT4ZINXXAIF52YGV');
});
