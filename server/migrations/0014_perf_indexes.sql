-- Performance indexes for bounded recent game searches and tournament creation limits.
CREATE INDEX IF NOT EXISTS idx_games_status_recent ON games(status, COALESCE(ended_at, started_at) DESC);
CREATE INDEX IF NOT EXISTS idx_tournaments_creator_status ON tournaments(creator_id, status);
