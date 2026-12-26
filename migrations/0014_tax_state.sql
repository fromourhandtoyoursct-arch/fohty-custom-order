-- The ship-to state (2-letter code) a checkout attempt's tax was decided by (#50, src/lib/tax.ts orderTax),
-- and one row per paid Square order whose "tax may need a correction" studio email has been claimed
-- (src/lib/tax-state-email.ts), so repeated or retried payment webhooks send one email.
-- A custom order keeps its state in brief_json.state (confirmCustomOrder).
-- One-shot (scripts/check-migrations.mjs ONE_SHOT): SQLite has no ADD COLUMN IF NOT EXISTS.
ALTER TABLE checkout_attempts ADD COLUMN tax_state TEXT;
CREATE TABLE IF NOT EXISTS tax_state_emails (
  square_order_id TEXT PRIMARY KEY,
  used_state TEXT NOT NULL,
  shipped_state TEXT NOT NULL,
  sent_at INTEGER NOT NULL DEFAULT (unixepoch())
);
