-- One row per shipped Square fulfillment whose tracking email has been claimed, so
-- repeated or retried order.fulfillment.updated webhooks send the buyer one email.
CREATE TABLE IF NOT EXISTS tracking_emails (
  square_order_id TEXT NOT NULL,
  fulfillment_uid TEXT NOT NULL,
  tracking_number TEXT NOT NULL,
  sent_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (square_order_id, fulfillment_uid)
);
