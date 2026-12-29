CREATE TABLE IF NOT EXISTS device_handoffs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    code_hash TEXT NOT NULL UNIQUE,
    redirect_path TEXT NOT NULL DEFAULT '/',
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    consumed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_device_handoffs_expires ON device_handoffs(expires_at);
CREATE INDEX IF NOT EXISTS idx_device_handoffs_user ON device_handoffs(user_id);
