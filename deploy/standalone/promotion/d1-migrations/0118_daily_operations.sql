-- Only the latest redacted projection is kept. Drafts are independent of evidence.
CREATE TABLE IF NOT EXISTS daily_operations_source (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    captured_at INTEGER NOT NULL,
    payload TEXT NOT NULL CHECK (json_valid(payload))
);
CREATE TABLE IF NOT EXISTS daily_operations_drafts (
    business_date TEXT PRIMARY KEY NOT NULL,
    revision TEXT NOT NULL,
    plan TEXT NOT NULL CHECK (json_valid(plan)),
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
