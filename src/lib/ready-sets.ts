/**
 * The studio's "Ready to ship" switch per set (#51), saved in ready_sets
 * (migrations/0015_ready_sets.sql) from /admin/sets. A set with no row, or
 * ready 0, is made to order. Gift cards, custom orders and monthly plans are
 * not sets and get no label.
 */

/** The label under a set's price on its card and under the size line on its page. */
export function readyLabel(ready: boolean): string {
  return ready ? 'Ready to ship' : 'Made to order';
}

/** The product page's timing line under the label. */
export function readyTiming(ready: boolean): string {
  return ready ? 'Ships in 2 to 3 business days.' : 'Made by hand for you. Ships in 3 to 5 business days.';
}

/** The Square item ids the studio has switched to Ready to ship. */
export async function readySetIds(db: D1Database): Promise<Set<string>> {
  const rows = await db.prepare(`SELECT item_id FROM ready_sets WHERE ready = 1`).all<{ item_id: string }>();
  return new Set((rows.results ?? []).map((r) => r.item_id));
}

/** Saves the switch for one set; the caller checks the studio account and that the set is shown. */
export async function setReady(db: D1Database, itemId: string, ready: boolean): Promise<void> {
  await db.prepare(
    `INSERT INTO ready_sets (item_id, ready, updated_at) VALUES (?, ?, unixepoch())
       ON CONFLICT(item_id) DO UPDATE SET ready = excluded.ready, updated_at = excluded.updated_at`
  ).bind(itemId, ready ? 1 : 0).run();
}
