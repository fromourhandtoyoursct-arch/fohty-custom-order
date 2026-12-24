-- The "This is a gift" details of a shop bag (#25), kept in D1 and never in Square metadata.
-- cart_gift_details: the bag's details while the buyer shops (src/lib/cart-gift.ts); carts
-- live in KV, so this is keyed by the cart cookie's id.
-- checkout_attempt_gifts: the copy frozen when the Square payment link is made
-- (src/lib/checkout.ts createPaymentLink), so a later bag edit cannot change a paid order.
-- Column names follow gift_card_activations. deliver_on is YYYY-MM-DD or NULL (send at payment).
CREATE TABLE IF NOT EXISTS cart_gift_details (
  cart_id TEXT PRIMARY KEY,
  sender_name TEXT NOT NULL,
  recipient_name TEXT NOT NULL,
  recipient_email TEXT NOT NULL,
  deliver_on TEXT,
  gift_message TEXT NOT NULL DEFAULT '' CHECK (length(gift_message) <= 500),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS checkout_attempt_gifts (
  idempotency_key TEXT PRIMARY KEY REFERENCES checkout_attempts(idempotency_key),
  sender_name TEXT NOT NULL,
  recipient_name TEXT NOT NULL,
  recipient_email TEXT NOT NULL,
  deliver_on TEXT,
  gift_message TEXT NOT NULL DEFAULT '' CHECK (length(gift_message) <= 500),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
