-- The studio's Instagram posts and reels (#33), copied by the hourly sync (src/lib/instagram.ts syncInstagram).
-- image_url is the picture link Instagram sent at synced_at (a reel's cover); links expire, so each sync
-- replaces it, and it is NULL when Instagram sent none. caption is NULL when Instagram did not send captions.
-- permalink is NULL when Instagram left it out (a post with copyrighted material).
-- auto_hidden is 1 when the caption reads as an event (EVENT_WORDS). choice is the studio's own Hide or
-- Show, which beats auto_hidden; a sync never writes it. posted_at and synced_at are unix seconds.
-- Re-runnable (CREATE ... IF NOT EXISTS), so not in scripts/check-migrations.mjs ONE_SHOT.
CREATE TABLE IF NOT EXISTS instagram_posts (
  id TEXT PRIMARY KEY,
  permalink TEXT,
  media_type TEXT NOT NULL,
  image_url TEXT,
  caption TEXT,
  posted_at INTEGER NOT NULL,
  auto_hidden INTEGER NOT NULL DEFAULT 0 CHECK (auto_hidden IN (0, 1)),
  choice TEXT CHECK (choice IS NULL OR choice IN ('hide', 'show')),
  synced_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS instagram_posts_posted_at ON instagram_posts (posted_at DESC);
