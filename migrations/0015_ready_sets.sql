-- The studio's "Ready to ship" switch per set (#51), set on /admin/sets (src/lib/ready-sets.ts setReady).
-- item_id is the Square item id. ready is 1 while the set is on hand; a set with no row, or ready 0,
-- is made to order. updated_at is unix seconds of the last switch.
-- Re-runnable (CREATE ... IF NOT EXISTS), so not in scripts/check-migrations.mjs ONE_SHOT.
CREATE TABLE IF NOT EXISTS ready_sets (
  item_id TEXT PRIMARY KEY,
  ready INTEGER NOT NULL DEFAULT 0 CHECK (ready IN (0, 1)),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
