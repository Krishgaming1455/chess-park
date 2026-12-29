-- Add visibility column for live/completed games so private-link games stay hidden from the public lobby.
ALTER TABLE games ADD COLUMN is_public INTEGER NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS idx_games_public_recent ON games(is_public, is_shared, status, ended_at DESC);
