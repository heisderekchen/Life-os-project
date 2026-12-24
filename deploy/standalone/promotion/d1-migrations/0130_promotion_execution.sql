-- One execution audit per command. A later observation never changes the original receipt.
CREATE TABLE IF NOT EXISTS promotion_execution (
    request_id TEXT PRIMARY KEY NOT NULL,
    attempt INTEGER NOT NULL DEFAULT 1 CHECK(attempt BETWEEN 1 AND 3),
    platform_fen INTEGER,
    outcome TEXT,
    reason TEXT,
    received_ms INTEGER,
    resolved_ms INTEGER
);
CREATE TABLE IF NOT EXISTS promotion_device (
    id INTEGER PRIMARY KEY CHECK(id=1),
    pulse_ms INTEGER NOT NULL,
    page_state TEXT NOT NULL,
    fast_locked INTEGER NOT NULL,
    standard_locked INTEGER NOT NULL,
    pending INTEGER NOT NULL
);
