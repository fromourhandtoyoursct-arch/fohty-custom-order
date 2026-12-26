/**
 * Sales tax by ship-to state (#50): the tax part of a Square payment link's order for the
 * bag, the style quiz plan and a custom order. Connecticut orders carry Square's own tax
 * (SQUARE_CT_TAX_ID, its rate kept in Square) on the whole order, shipping included; any
 * other state carries none. Square's own tax rules never apply (auto_apply_taxes false).
 */
import { stateCode } from './us-states';

export interface OrderTax {
  taxes?: Array<{ catalog_object_id: string; scope: 'ORDER' }>;
  pricing_options: { auto_apply_taxes: false };
}

/**
 * The order's tax part for a ship-to state (a code or full name, as stateCode reads it).
 * Throws when the tax id is empty or the state is none, so no link is made with a wrong tax.
 */
export function orderTax(taxId: string | undefined, state: string | undefined): OrderTax {
  if (!taxId?.trim()) throw new Error('tax: SQUARE_CT_TAX_ID is empty');
  const code = stateCode(state ?? '');
  if (!code) throw new Error(`tax: no ship-to state (${JSON.stringify(state ?? '')})`);
  return code === 'CT'
    ? { taxes: [{ catalog_object_id: taxId.trim(), scope: 'ORDER' }], pricing_options: { auto_apply_taxes: false } }
    : { pricing_options: { auto_apply_taxes: false } };
}
