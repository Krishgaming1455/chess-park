CREATE TABLE IF NOT EXISTS community_puzzles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fen_before TEXT NOT NULL UNIQUE,
    color TEXT NOT NULL CHECK (color IN ('w', 'b')),
    phase TEXT NOT NULL CHECK (phase IN ('opening', 'middlegame', 'endgame')),
    move_number INTEGER NOT NULL,
    played_san TEXT NOT NULL,
    played_uci TEXT NOT NULL,
    best_san TEXT NOT NULL,
    best_uci TEXT NOT NULL,
    classification TEXT NOT NULL,
    refutation_line TEXT NOT NULL DEFAULT '',
    opp_last_from TEXT,
    opp_last_to TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_community_puzzles_phase ON community_puzzles(phase, id DESC);
