/**
 * Every shipping timing sentence the site and its emails show (#51), in one place: the product
 * page, the bag, the checkout's shipping cards, the set thank-you email (src/lib/buyer-emails.ts),
 * the /subscriptions Shipping section and the style quiz's Standard and Rush lines. A set is Ready to ship when
 * the studio switched it on at /admin/sets (src/lib/ready-sets.ts); the whole order ships together,
 * so one made-to-order set gives the whole bag the made-to-order timing.
 */

/** The product page's timing line under the Ready to ship or Made to order label. */
export function readyTiming(ready: boolean): string {
  return ready ? 'Ships in 2 to 3 business days.' : 'Made by hand for you. Ships in 3 to 5 business days.';
}

/** A bag or order line as the timing reads it: its Square item id ('' when unknown) and quantity. */
export interface TimedLine {
  item_id: string;
  qty: number;
}

/**
 * True when every set in the bag is switched to Ready to ship and only one of it is wanted: the
 * switch means one set on hand, so a quantity over 1 (on one line, or over two sizes of the same
 * set) is made to order. A line with no item id is made to order; an empty bag is not all ready.
 */
export function bagAllReady(lines: readonly TimedLine[], readyIds: ReadonlySet<string>): boolean {
  if (lines.length === 0) return false;
  const qtyByItem = new Map<string, number>();
  for (const l of lines) {
    if (!l.item_id || !readyIds.has(l.item_id)) return false;
    qtyByItem.set(l.item_id, (qtyByItem.get(l.item_id) ?? 0) + l.qty);
  }
  return [...qtyByItem.values()].every((n) => n === 1);
}

/** Standard shipping's delivery time once a set has shipped, written only here. */
const DELIVERY_DAYS = '3 to 7 business days';

/** The Standard Shipping line on /subscriptions and in the style quiz. */
export const STANDARD_DELIVERY = `Delivered in ${DELIVERY_DAYS}.`;

export interface ShippingTiming {
  standard: string;
  rush: string;
}

/** The Standard and Rush sentences for a bag that is all ready, or has a made-to-order set. */
export function shippingTiming(allReady: boolean): ShippingTiming {
  return allReady
    ? {
        standard: `Ships in 2 to 3 business days, then delivered in ${DELIVERY_DAYS}.`,
        rush: 'Ships in 1 to 2 business days, priority delivery.',
      }
    : {
        standard: `Ships in 3 to 5 business days, then delivered in ${DELIVERY_DAYS}.`,
        rush: 'We make yours first. Ships in 1 to 2 business days, priority delivery.',
      };
}

/** The /subscriptions Shipping section's timing sentences. */
export const SUBSCRIPTIONS_SHIPPING_NOTE =
  'Sets marked Ready to ship leave in 2 to 3 business days. Sets made to order leave in 3 to 5 business days. Rush orders leave in 1 to 2 business days.';
