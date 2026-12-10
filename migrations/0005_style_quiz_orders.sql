-- Style quiz (Nail Tech's Pick) orders from /style-quiz/submit, saved before the customer
-- is sent to Square to pay. The Square payment link's checkout_attempts row carries
-- cart_id 'quiz:<id>', so the payment webhook finds this row and sends the emails.
-- status: pending (saved, link not made yet) | link_created | link_failed | paid.
CREATE TABLE IF NOT EXISTS style_quiz_orders (
  id TEXT PRIMARY KEY,
  user_id INTEGER REFERENCES users(id),
  email TEXT NOT NULL,
  tier TEXT NOT NULL,
  commitment INTEGER NOT NULL,
  shipping TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  answers_json TEXT NOT NULL,
  square_order_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS style_quiz_orders_square_order_idx ON style_quiz_orders(square_order_id);
CREATE INDEX IF NOT EXISTS style_quiz_orders_email_idx ON style_quiz_orders(email, created_at DESC);
