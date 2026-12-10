-- Gift a Set / Gift a Subscription: the delivery date the buyer chose (YYYY-MM-DD, Eastern).
-- A row with status 'scheduled' waits for the daily cron to send its recipient email on that date.
-- gift_kind ('gift_set' or 'gift_subscription') lets the cron word the email as payment would have.
-- ONE-SHOT: SQLite has no ADD COLUMN IF NOT EXISTS, so a second run fails with "duplicate
-- column". Apply only through wrangler's migration tool (`npm run migrate:remote`, which
-- runs `npm run db:migrate`), which records it in d1_migrations; listed in ONE_SHOT in
-- scripts/check-migrations.mjs.
ALTER TABLE gift_card_activations ADD COLUMN deliver_on TEXT;
ALTER TABLE gift_card_activations ADD COLUMN gift_kind TEXT;
CREATE INDEX IF NOT EXISTS idx_gc_scheduled ON gift_card_activations(status, deliver_on);
