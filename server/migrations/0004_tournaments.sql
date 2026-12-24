CREATE TABLE IF NOT EXISTS tournaments (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    creator_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    time_control TEXT NOT NULL,
    category TEXT NOT NULL,
    rated INTEGER NOT NULL DEFAULT 0,
    bot_level INTEGER NOT NULL DEFAULT 3,
    status TEXT NOT NULL DEFAULT 'open', -- 'open' | 'active' | 'completed'
    current_round INTEGER NOT NULL DEFAULT 0,
    total_rounds INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    started_at TEXT,
    ended_at TEXT
);

CREATE TABLE IF NOT EXISTS tournament_participants (
    tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    score REAL NOT NULL DEFAULT 0.0,
    games_played INTEGER NOT NULL DEFAULT 0,
    joined_at TEXT NOT NULL,
    PRIMARY KEY (tournament_id, user_id)
);

CREATE TABLE IF NOT EXISTS tournament_matches (
    id TEXT PRIMARY KEY,
    tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
    round_number INTEGER NOT NULL,
    white_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    black_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    is_bot_match INTEGER NOT NULL DEFAULT 0,
    bot_level INTEGER,
    game_id TEXT REFERENCES games(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'active' | 'completed'
    result TEXT, -- '1-0' | '0-1' | '1/2-1/2' | 'aborted'
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tournaments_status_created
    ON tournaments(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_tournament_matches_tid_round
    ON tournament_matches(tournament_id, round_number);
