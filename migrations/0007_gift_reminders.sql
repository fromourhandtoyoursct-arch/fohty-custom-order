-- One reminder email to the buyer of a gift left unpaid (src/lib/abandoned-cart.ts
-- sweepUnpaidGifts): set when the hourly cron claims the gift, so it is sent once.
-- One-shot (scripts/check-migrations.mjs ONE_SHOT): SQLite has no ADD COLUMN IF NOT EXISTS.
ALTER TABLE gift_purchases ADD COLUMN reminder_sent_at INTEGER;
