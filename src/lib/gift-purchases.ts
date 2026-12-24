/**
 * Started gift purchases (Gift a Set / Gift a Subscription, src/routes/subscriptions.tsx):
 * a gift_purchases row is saved as 'link_created' once Square returns the payment
 * link, and the payment webhook marks it 'paid'. The studio's /admin/orders lists
 * the ones still unpaid, with the buyer's email.
 */

export interface GiftPurchase {
  id: string;
  square_order_id: string | null;
  gift_kind: 'gift_set' | 'gift_subscription';
  sender_name: string;
  sender_email: string;
  recipient_name: string;
  recipient_email: string;
  amount_cents: number;
  payment_link_url: string;
}

export interface UnpaidGift extends GiftPurchase { created_at: number }

/** Saves a gift purchase sent to Square to pay, as 'link_created'. */
export async function recordGiftPurchase(db: D1Database, g: GiftPurchase): Promise<void> {
  await db.prepare(
    `INSERT INTO gift_purchases (id, square_order_id, gift_kind, sender_name, sender_email, recipient_name, recipient_email, amount_cents, payment_link_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(g.id, g.square_order_id, g.gift_kind, g.sender_name, g.sender_email, g.recipient_name, g.recipient_email, g.amount_cents, g.payment_link_url).run();
}

/** Payment webhook: moves the order's started gift from 'link_created' to 'paid' (a repeat changes nothing). */
export async function markGiftPurchasePaid(db: D1Database, squareOrderId: string): Promise<void> {
  await db.prepare(
    `UPDATE gift_purchases SET status = 'paid', paid_at = unixepoch()
       WHERE square_order_id = ? AND status = 'link_created'`
  ).bind(squareOrderId).run();
}

/** Every gift still 'link_created', newest first. The caller checks the studio account first. */
export async function unpaidGiftPurchases(db: D1Database): Promise<UnpaidGift[]> {
  const rows = await db.prepare(
    `SELECT id, square_order_id, gift_kind, sender_name, sender_email, recipient_name, recipient_email, amount_cents, payment_link_url, created_at
       FROM gift_purchases WHERE status = 'link_created' ORDER BY created_at DESC, rowid DESC`
  ).all<UnpaidGift>();
  return rows.results ?? [];
}
