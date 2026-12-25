-- The account's saved nail sizes (#40), as JSON {"left": [5 sizes], "right": [5 sizes] | null} in
-- src/lib/nail-sizes.ts order (thumb, pointer, middle, ring, pinky; "" for a finger not given).
-- NULL until a custom order is sent with "I know my sizes" and at least one size.
-- One-shot (scripts/check-migrations.mjs ONE_SHOT): SQLite has no ADD COLUMN IF NOT EXISTS.
ALTER TABLE users ADD COLUMN nail_sizes TEXT;
