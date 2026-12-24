-- The buyer's "<Recipient> has received your gift" note (src/lib/buyer-emails.ts sendGiftDeliveredNote):
-- set when the recipient's gift email is sent and the note is claimed, so each order's buyer gets one.
-- One-shot (scripts/check-migrations.mjs ONE_SHOT): SQLite has no ADD COLUMN IF NOT EXISTS.
ALTER TABLE buyer_emails ADD COLUMN delivered_note_sent_at INTEGER;
