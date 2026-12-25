import { squareFetch } from './square';
import type { Env } from '../types';

/**
 * The custom_orders table (migrations/0002_custom_orders.sql), created on
 * first use too, so a database the migration has not reached still works.
 */
export async function ensureCustomOrdersTable(db: D1Database): Promise<void> {
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS custom_orders (
      id TEXT PRIMARY KEY, user_id INTEGER, email TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'awaiting-review', brief_json TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    )`
  ).run().catch(() => undefined);
}

const FINGERS = [['thumb', 'Thumb'], ['index', 'Index'], ['middle', 'Middle'], ['ring', 'Ring'], ['pinky', 'Pinky']] as const;

/** Reads a saved brief; a field that is missing, of the wrong type or unreadable comes back blank. */
export function readBrief(json: string) {
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed as Record<string, unknown>;
  } catch { /* an unreadable brief lists with its blank fields */ }
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const fingers = raw.fingers && typeof raw.fingers === 'object' ? (raw.fingers as Record<string, unknown>) : {};
  return {
    name: [text(raw.firstName), text(raw.lastName)].filter(Boolean).join(' '),
    email: text(raw.email),
    phone: text(raw.phone),
    shape: text(raw.shape),
    length: text(raw.length),
    quantity: text(raw.quantity),
    deadline: text(raw.deadline),
    styles: list(raw.styles).join(', '),
    finishes: list(raw.finishes).join(', '),
    uniformity: text(raw.uniformity),
    fingers: FINGERS.map(([key, label]) => [label, text(fingers[key])] as const),
    dreamDesign: text(raw.dreamDesign),
    // A list, not joined: photo i is stored at `${ref}/${i}` (lib/order-photos.ts).
    photos: list(raw.photoNames),
  };
}

/** The studio's typed price in dollars ("65" or "65.00") as cents; null for anything else or zero. */
export function parseDollarsToCents(text: string): number | null {
  const m = /^(\d{1,5})(?:\.(\d{2}))?$/.exec(text.trim());
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number(m[2] ?? '0');
  return cents > 0 ? cents : null;
}

/**
 * Makes the Square payment link the studio sends a custom order's buyer. Its order
 * carries metadata fothy_kind custom_order and the custom order id, which is how the
 * payment webhook knows to send the custom thank-you (src/lib/buyer-emails.ts).
 * The buyer's email is prefilled so Square's payment carries it. Square errors throw.
 */
export async function createCustomOrderPayLink(
  env: Env, order: { id: string; email: string }, amountCents: number
): Promise<string> {
  const resp = await squareFetch<{ payment_link?: { url?: string } }>(env, '/v2/online-checkout/payment-links', {
    method: 'POST',
    idempotencyKey: crypto.randomUUID(),
    body: {
      order: {
        location_id: env.SQUARE_LOCATION_ID,
        reference_id: order.id,
        line_items: [{ name: 'Custom set', quantity: '1', base_price_money: { amount: amountCents, currency: 'USD' } }],
        metadata: { fothy_kind: 'custom_order', fothy_custom_order_id: order.id },
      },
      checkout_options: { ask_for_shipping_address: true, allow_tipping: false },
      pre_populated_data: { buyer_email: order.email },
    },
  });
  const url = resp.payment_link?.url;
  if (!url) throw new Error('square payment link: no url in the response');
  return url;
}
