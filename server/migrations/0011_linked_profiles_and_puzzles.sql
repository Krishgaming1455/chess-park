ALTER TABLE users ADD COLUMN chesscom_username TEXT;
ALTER TABLE users ADD COLUMN lichess_username TEXT;

ALTER TABLE community_puzzles ADD COLUMN rating INTEGER NOT NULL DEFAULT 1200;
ALTER TABLE community_puzzles ADD COLUMN themes TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_community_puzzles_rating ON community_puzzles(rating);
