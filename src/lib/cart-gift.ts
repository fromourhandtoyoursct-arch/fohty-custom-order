/**
 * The "This is a gift" details of a shop bag (#25), in D1 (migrations/0010_gift_orders.sql).
 * The bag's copy is saved, read and cleared here; createPaymentLink (src/lib/checkout.ts)
 * freezes it onto the checkout attempt, read back with loadAttemptGift. The bag route
 * (src/routes/cart.tsx, POST /cart/gift) checks them with validateCartGift first; the schema
 * also refuses a message over 500.
 */
import { INVALID_EMAIL } from './email';
import { EMAIL_RE, parseDeliverOn } from './gift-delivery';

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

/** The bag's gift form fields as posted, named as on the /subscriptions gift forms. */
export interface GiftForm {
  sender_name: string;
  recipient_name: string;
  recipient_email: string;
  deliver_on: string;
  message: string;
}

export type GiftField = keyof GiftForm;

/** The inline message under each refused field. */
export type GiftErrors = Partial<Record<GiftField, string>>;

/**
 * The ticked box's fields as GiftDetails, or the inline error of each refused field.
 * `today` is YYYY-MM-DD in the studio's time zone (easternDate), the day the gift run uses.
 */
export function validateCartGift(form: GiftForm, today: string): { gift: GiftDetails } | { errors: GiftErrors } {
  const sender = form.sender_name.trim();
  const recipient = form.recipient_name.trim();
  const email = form.recipient_email.trim();
  const rawDate = form.deliver_on.trim();
  const message = form.message.trim();
  const errors: GiftErrors = {};
  if (!sender) errors.sender_name = 'Please enter your name.';
  else if (sender.length > 120) errors.sender_name = 'Please keep your name to 120 characters.';
  if (!recipient) errors.recipient_name = "Please enter the recipient's name.";
  else if (recipient.length > 120) errors.recipient_name = "Please keep the recipient's name to 120 characters.";
  if (!email) errors.recipient_email = "Please enter the recipient's email.";
  else if (email.length > 200 || !EMAIL_RE.test(email)) errors.recipient_email = INVALID_EMAIL;
  const deliverOn = rawDate ? parseDeliverOn(rawDate) : null;
  if (rawDate && !deliverOn) errors.deliver_on = 'Please choose a real date, or leave it empty.';
  else if (deliverOn && deliverOn < today) errors.deliver_on = 'Please choose today or a later date.';
  if (message.length > 500) errors.message = 'Please keep the message to 500 characters.';
  if (Object.keys(errors).length > 0) return { errors };
  return { gift: { sender_name: sender, recipient_name: recipient, recipient_email: email, deliver_on: deliverOn, gift_message: message } };
}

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
