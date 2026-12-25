/**
 * The studio's business Gmail: where custom order emails go, and the only
 * account allowed into the private /admin pages.
 */
export const STUDIO_EMAIL = 'FromOurHandToYours.CT@gmail.com';

/** True only for the studio address, ignoring case and outer spaces. */
export function isAdminEmail(email: string | null | undefined): boolean {
  return typeof email === 'string' && email.trim().toLowerCase() === STUDIO_EMAIL.toLowerCase();
}

/** The statuses the studio can set on a custom order, as saved and as shown. */
export const ORDER_STATUSES = [
  ['new', 'New'], ['in-progress', 'In progress'], ['confirmed', 'Confirmed'], ['paid', 'Paid'],
  ['closed', 'Closed'], ['done', 'Done'], ['spam', 'Spam'],
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number][0];

export function isOrderStatus(v: unknown): v is OrderStatus {
  return ORDER_STATUSES.some(([value]) => value === v);
}

/** A saved status as one of ORDER_STATUSES: 'awaiting-review' (the table's default) and any other value read as New. */
export function orderStatus(saved: unknown): OrderStatus {
  return isOrderStatus(saved) ? saved : 'new';
}

/** The shown label of a saved status, read as orderStatus() reads it. */
export function customOrderStatusLabel(saved: unknown): string {
  const status = orderStatus(saved);
  return ORDER_STATUSES.find(([value]) => value === status)![1];
}

/**
 * confirmed_at: when the studio confirmed it (src/lib/custom-orders.ts confirmCustomOrder), null before;
 * paid_at: when its pay link was paid (markCustomOrderPaid), null before; closed_at: when the hourly
 * sweep closed it unpaid (sweepCustomOrders), null before and after a new Confirm.
 */
export interface OrderRow { id: string; brief_json: string; created_at: number; status: OrderStatus; confirmed_at: number | null; paid_at: number | null; closed_at: number | null }

/**
 * True when the studio may Confirm the order: New or In progress and never confirmed, or closed
 * unpaid by the sweep (its pay link deleted), which a new Confirm reopens with a new link.
 */
export function isConfirmable(o: { status: OrderStatus; confirmed_at: number | null; closed_at: number | null }): boolean {
  return o.confirmed_at === null ? o.status === 'new' || o.status === 'in-progress' : o.status === 'closed' && o.closed_at !== null;
}

/** True only when the signed-in user id belongs to the studio account. */
export async function isStudioUser(db: D1Database, userId: number | null | undefined): Promise<boolean> {
  if (!userId) return false;
  const user = await db.prepare(`SELECT email FROM users WHERE id = ?`).bind(userId).first<{ email: string }>();
  return isAdminEmail(user?.email);
}

/**
 * Every saved custom order, newest first, for the studio account only. The
 * check and the read are one step, so no page can list orders without it:
 * null for a signed-out visitor, an unknown user id or any other email.
 * A filter that is one of ORDER_STATUSES lists only that status; any other
 * filter (none, or an unknown one) lists every order but Spam.
 */
export async function studioOrders(
  db: D1Database, userId: number | null | undefined, filter?: string
): Promise<OrderRow[] | null> {
  if (!(await isStudioUser(db, userId))) return null;
  const rows = await db.prepare(
    `SELECT id, status, brief_json, created_at, confirmed_at, paid_at, closed_at FROM custom_orders ORDER BY created_at DESC, rowid DESC`
  ).all<Omit<OrderRow, 'status'> & { status: unknown }>();
  const orders = (rows.results ?? []).map((r) => ({ ...r, status: orderStatus(r.status) }));
  return isOrderStatus(filter)
    ? orders.filter((o) => o.status === filter)
    : orders.filter((o) => o.status !== 'spam');
}

/**
 * Saves a status on one order, for the studio account only. False, with
 * nothing saved, for any other user, a status not in ORDER_STATUSES or an
 * order id that does not exist.
 */
export async function setOrderStatus(
  db: D1Database, userId: number | null | undefined, id: string, status: string
): Promise<boolean> {
  if (!isOrderStatus(status) || !(await isStudioUser(db, userId))) return false;
  const res = await db.prepare(`UPDATE custom_orders SET status = ? WHERE id = ?`).bind(status, id).run();
  return (res.meta?.changes ?? 0) > 0;
}
