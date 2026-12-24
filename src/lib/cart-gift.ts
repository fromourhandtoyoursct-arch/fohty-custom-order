/**
 * The "This is a gift" details of a shop bag (#25), in D1 (migrations/0010_gift_orders.sql).
 * The bag's copy is saved, read and cleared here; createPaymentLink (src/lib/checkout.ts)
 * freezes it onto the checkout attempt, read back with loadAttemptGift. The route that
 * takes them from the buyer validates them first; the schema refuses a message over 500.
 */

export interface GiftDetails {
  /** "Your Name" as typed. */
  sender_name: string;
  recipient_name: string;
  recipient_email: string;
  /** YYYY-MM-DD, or null to send the gift email at payment. */
  deliver_on: string | null;
  gift_message: string;
}

const COLUMNS = 'sender_name, recipient_name, recipient_email, deliver_on, gift_message';

export async function saveCartGift(db: D1Database, cartId: string, g: GiftDetails): Promise<void> {
  await db.prepare(
    `INSERT INTO cart_gift_details (cart_id, ${COLUMNS}, updated_at) VALUES (?, ?, ?, ?, ?, ?, unixepoch())
       ON CONFLICT(cart_id) DO UPDATE SET sender_name = excluded.sender_name, recipient_name = excluded.recipient_name,
         recipient_email = excluded.recipient_email, deliver_on = excluded.deliver_on,
         gift_message = excluded.gift_message, updated_at = excluded.updated_at`
  ).bind(cartId, g.sender_name, g.recipient_name, g.recipient_email, g.deliver_on, g.gift_message).run();
}

export async function loadCartGift(db: D1Database, cartId: string): Promise<GiftDetails | null> {
  return db.prepare(`SELECT ${COLUMNS} FROM cart_gift_details WHERE cart_id = ?`).bind(cartId).first<GiftDetails>();
}

export async function clearCartGift(db: D1Database, cartId: string): Promise<void> {
  await db.prepare(`DELETE FROM cart_gift_details WHERE cart_id = ?`).bind(cartId).run();
}

/** The gift copy frozen onto one checkout attempt; a repeat for the same key keeps the first copy. */
export async function freezeAttemptGift(db: D1Database, idempotencyKey: string, g: GiftDetails): Promise<void> {
  await db.prepare(
    `INSERT INTO checkout_attempt_gifts (idempotency_key, ${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(idempotency_key) DO NOTHING`
  ).bind(idempotencyKey, g.sender_name, g.recipient_name, g.recipient_email, g.deliver_on, g.gift_message).run();
}

export async function loadAttemptGift(db: D1Database, idempotencyKey: string): Promise<GiftDetails | null> {
  return db.prepare(`SELECT ${COLUMNS} FROM checkout_attempt_gifts WHERE idempotency_key = ?`).bind(idempotencyKey).first<GiftDetails>();
}
