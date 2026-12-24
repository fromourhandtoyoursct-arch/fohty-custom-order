-- Gift a Set / Gift a Subscription purchases as they are started on /subscriptions#gift,
-- saved once Square returns the payment link, so the studio can see unpaid gifts and
-- reach the buyer (sender_email). id is the payment link's reference_id; square_order_id
-- is the order Square made for the link, which the payment webhook matches.
-- status: link_created (sent to Square to pay) | paid (payment webhook).
-- A table of its own, not a row in gift_card_activations: the payment webhook claims a
-- paid gift there with INSERT ... ON CONFLICT DO NOTHING, which a row seeded at start would block.
CREATE TABLE IF NOT EXISTS gift_purchases (
  id TEXT PRIMARY KEY,
  square_order_id TEXT,
  gift_kind TEXT NOT NULL,
  sender_name TEXT NOT NULL,
  sender_email TEXT NOT NULL,
  recipient_name TEXT NOT NULL,
  recipient_email TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  payment_link_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'link_created',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  paid_at INTEGER
);
CREATE INDEX IF NOT EXISTS gift_purchases_square_order_idx ON gift_purchases(square_order_id);
CREATE INDEX IF NOT EXISTS gift_purchases_status_idx ON gift_purchases(status, created_at DESC);
