-- One buyer "Thank you for your purchase" email per paid Square order (src/lib/buyer-emails.ts):
-- the payment webhook claims the order id here with INSERT ... ON CONFLICT DO NOTHING before it
-- sends, so Square's repeated payment.created / payment.updated events send the buyer one email.
CREATE TABLE IF NOT EXISTS buyer_emails (
  order_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  sent_at INTEGER NOT NULL DEFAULT (unixepoch()),
  buyer_email TEXT NOT NULL,
  buyer_first_name TEXT NOT NULL DEFAULT '',
  recipient_first_name TEXT NOT NULL DEFAULT ''
);
