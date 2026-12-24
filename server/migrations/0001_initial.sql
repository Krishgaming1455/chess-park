-- Chess Park initial schema (Contracts v1.1)

CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    is_claimed INTEGER NOT NULL DEFAULT 0,
    password_hash TEXT,
    rating_bullet INTEGER NOT NULL DEFAULT 1200,
    rating_blitz INTEGER NOT NULL DEFAULT 1200,
    rating_rapid INTEGER NOT NULL DEFAULT 1200,
    peak_bullet INTEGER NOT NULL DEFAULT 1200,
    peak_blitz INTEGER NOT NULL DEFAULT 1200,
    peak_rapid INTEGER NOT NULL DEFAULT 1200,
    games_played INTEGER NOT NULL DEFAULT 0,
    wins INTEGER NOT NULL DEFAULT 0,
    losses INTEGER NOT NULL DEFAULT 0,
    draws INTEGER NOT NULL DEFAULT 0,
    created_ip TEXT,
    created_ua TEXT,
    last_ip TEXT,
    last_ua TEXT,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
);

CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    created_ip TEXT,
    created_ua TEXT,
    created_at TEXT NOT NULL,
    rotated_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    last_used_at TEXT NOT NULL
);
CREATE INDEX idx_sessions_user_id ON sessions(user_id);
CREATE INDEX idx_sessions_expires_at ON sessions(expires_at);

CREATE TABLE challenges (
    id TEXT PRIMARY KEY,
    creator_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    time_control TEXT NOT NULL,       -- "1+0" | "3+0" | "5+0" | "10+0" | "15+10" | "unlimited"
    category TEXT NOT NULL,           -- "bullet" | "blitz" | "rapid" | "unlimited"
    rated INTEGER NOT NULL DEFAULT 1, -- 0 | 1
    color_pref TEXT NOT NULL,         -- "white" | "black" | "random"
    is_public INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL,             -- "open" | "accepted" | "cancelled" | "expired"
    game_id TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);
CREATE INDEX idx_challenges_status_public ON challenges(status, is_public);
CREATE INDEX idx_challenges_creator ON challenges(creator_id, status);

CREATE TABLE games (
    id TEXT PRIMARY KEY,
    white_id TEXT REFERENCES users(id),          -- NULL when white is a bot
    black_id TEXT REFERENCES users(id),          -- NULL when black is a bot
    opponent_type TEXT NOT NULL DEFAULT 'human', -- "human" | "bot"
    bot_level INTEGER,                           -- 1..8 when opponent_type = "bot"
    time_control TEXT NOT NULL,
    category TEXT NOT NULL,
    rated INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL,                        -- "active" | "completed" | "aborted"
    result TEXT,                                 -- "1-0" | "0-1" | "1/2-1/2" | "*"
    termination TEXT,                            -- "checkmate" | "resignation" | "timeout" | "stalemate" | "insufficient_material" | "threefold_repetition" | "fifty_move_rule" | "draw_agreement" | "abandoned" | "aborted"
    initial_fen TEXT NOT NULL,
    final_fen TEXT NOT NULL,
    pgn TEXT NOT NULL DEFAULT '',
    moves_json TEXT NOT NULL DEFAULT '[]',       -- JSON array of MoveRecord
    white_ms INTEGER NOT NULL DEFAULT 0,
    black_ms INTEGER NOT NULL DEFAULT 0,
    last_move_at TEXT,
    opening_eco TEXT,
    opening_name TEXT,
    white_rating_before INTEGER,
    black_rating_before INTEGER,
    white_rating_after INTEGER,
    black_rating_after INTEGER,
    started_at TEXT NOT NULL,
    ended_at TEXT
);
CREATE INDEX idx_games_white_id ON games(white_id, started_at DESC);
CREATE INDEX idx_games_black_id ON games(black_id, started_at DESC);
CREATE INDEX idx_games_status ON games(status);

CREATE TABLE rating_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    category TEXT NOT NULL,           -- "bullet" | "blitz" | "rapid"
    rating_before INTEGER NOT NULL,
    rating_after INTEGER NOT NULL,
    recorded_at TEXT NOT NULL
);
CREATE INDEX idx_rating_history_user_cat ON rating_history(user_id, category, recorded_at ASC);
