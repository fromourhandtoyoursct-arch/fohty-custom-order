-- A paid bag order's Ready to ship sets (#51, src/lib/paid-set-orders.ts takeReadySets): taken_json is
-- the JSON array of Square item ids this order switched off in ready_sets; switched is 1 once they were.
-- One row per order, so a repeated payment webhook switches nothing off again.
-- studio_order_emails claims the studio's "New paid order" email once per order (sendStudioOrderEmail);
-- a failed send deletes its row, so Square's retry sends it.
-- Re-runnable (CREATE ... IF NOT EXISTS), so not in scripts/check-migrations.mjs ONE_SHOT.
CREATE TABLE IF NOT EXISTS paid_set_orders (
  order_id TEXT PRIMARY KEY,
  taken_json TEXT NOT NULL DEFAULT '[]',
  switched INTEGER NOT NULL DEFAULT 0 CHECK (switched IN (0, 1)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS studio_order_emails (
  order_id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
