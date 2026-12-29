ALTER TABLE sessions ADD COLUMN prev_token_hash TEXT;
ALTER TABLE sessions ADD COLUMN prev_token_expires_at TEXT;

CREATE INDEX IF NOT EXISTS idx_sessions_prev_token_hash ON sessions(prev_token_hash);

ALTER TABLE community_puzzles ADD COLUMN source TEXT NOT NULL DEFAULT 'user';
CREATE INDEX IF NOT EXISTS idx_community_puzzles_source ON community_puzzles(source, id);
