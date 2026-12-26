/**
 * US states, DC and the inhabited territories, by USPS code (#45). The guest checkout, the
 * style quiz and the custom order's Step 1 and studio Confirm (#50) read the State box with stateCode
 * on the server and, through US_STATE_LOOKUP printed into the page (src/views/us-states.ts), with
 * usStateCode in public/js/us-states.js on the checkout, style quiz and custom order pages.
 */
export const US_STATES: Readonly<Record<string, string>> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado',
  CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho',
  IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana',
  ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi',
  MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
  NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma',
  OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota',
  TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington',
  WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
  DC: 'District of Columbia',
  AS: 'American Samoa', GU: 'Guam', MP: 'Northern Mariana Islands', PR: 'Puerto Rico', VI: 'Virgin Islands',
};

/** The inline message for a State box that names no US state, on the page and from the server. */
export const STATE_ERROR = 'Please enter your state, like CT or Connecticut.';

/**
 * Each accepted spelling, as stateKey gives it, to its code: the code and the full name.
 * The page scripts use this same object (printed as #us-states) with the same key rule.
 */
export const US_STATE_LOOKUP: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(US_STATES).flatMap(([code, name]) => [[code, code], [stateKey(name), code]]),
);

/** Trimmed, inner runs of spaces made one, upper case: the page scripts apply the same rule. */
export function stateKey(typed: string): string {
  return typed.trim().replace(/\s+/g, ' ').toUpperCase();
}

/** The 2-letter code for a typed US state code or full name, any case; null for anything else. */
export function stateCode(typed: string): string | null {
  return Object.hasOwn(US_STATE_LOOKUP, stateKey(typed)) ? US_STATE_LOOKUP[stateKey(typed)]! : null;
}
