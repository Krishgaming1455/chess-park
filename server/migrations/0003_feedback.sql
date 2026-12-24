CREATE TABLE IF NOT EXISTS feedback_items (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    username TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'bug',
    message TEXT NOT NULL,
    page_url TEXT,
    image_path TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    resolution_note TEXT,
    created_at TEXT NOT NULL,
    resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_feedback_status ON feedback_items(status, created_at DESC);
