/**
 * The studio's business Gmail: where custom order emails go, and the only
 * account allowed into the private /admin pages.
 */
export const STUDIO_EMAIL = 'FromOurHandToYours.CT@gmail.com';

/** True only for the studio address, ignoring case and outer spaces. */
export function isAdminEmail(email: string | null | undefined): boolean {
  return typeof email === 'string' && email.trim().toLowerCase() === STUDIO_EMAIL.toLowerCase();
}

export interface OrderRow { id: string; brief_json: string; created_at: number }

/**
 * Every saved custom order, newest first, for the studio account only. The
 * check and the read are one step, so no page can list orders without it:
 * null for a signed-out visitor, an unknown user id or any other email.
 */
export async function studioOrders(db: D1Database, userId: number | null | undefined): Promise<OrderRow[] | null> {
  if (!userId) return null;
  const user = await db.prepare(`SELECT email FROM users WHERE id = ?`).bind(userId).first<{ email: string }>();
  if (!isAdminEmail(user?.email)) return null;
  const rows = await db.prepare(
    `SELECT id, brief_json, created_at FROM custom_orders ORDER BY created_at DESC, rowid DESC`
  ).all<OrderRow>();
  return rows.results ?? [];
}
