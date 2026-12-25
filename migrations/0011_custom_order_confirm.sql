-- The studio's Confirm on /admin/orders (#26, src/lib/custom-orders.ts confirmCustomOrder): the price and
-- ship-by date (YYYY-MM-DD) it confirms, the Square payment link and order it makes, and when each step of
-- the custom order happened (unix seconds). reminded_at, closed_at and paid_at are for the 24-hour reminder,
-- the 48-hour close and the paid event.
-- One-shot (scripts/check-migrations.mjs ONE_SHOT): SQLite has no ADD COLUMN IF NOT EXISTS.
ALTER TABLE custom_orders ADD COLUMN price_cents INTEGER;
ALTER TABLE custom_orders ADD COLUMN ship_by TEXT;
ALTER TABLE custom_orders ADD COLUMN square_order_id TEXT;
ALTER TABLE custom_orders ADD COLUMN payment_link_id TEXT;
ALTER TABLE custom_orders ADD COLUMN confirmed_at INTEGER;
ALTER TABLE custom_orders ADD COLUMN reminded_at INTEGER;
ALTER TABLE custom_orders ADD COLUMN closed_at INTEGER;
ALTER TABLE custom_orders ADD COLUMN paid_at INTEGER;
