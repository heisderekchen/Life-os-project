CREATE TABLE IF NOT EXISTS promotion_control_agent (
    id INTEGER PRIMARY KEY CHECK (id=1),
    seen_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS promotion_commands (
    request_id TEXT PRIMARY KEY,
    business_date TEXT NOT NULL,
    channel TEXT NOT NULL CHECK(channel IN ('fast','standard')),
    target TEXT NOT NULL CHECK(target IN ('推广中','已暂停')),
    captured_ms INTEGER NOT NULL,
    actor TEXT NOT NULL,
    revision TEXT NOT NULL,
    requested_ms INTEGER NOT NULL,
    claimed_ms INTEGER,
    completed_ms INTEGER,
    state TEXT NOT NULL CHECK(state IN ('queued','running','verified','failed','unknown')),
    UNIQUE(business_date,channel,captured_ms)
);
CREATE INDEX IF NOT EXISTS idx_promotion_commands_day ON promotion_commands(business_date,requested_ms DESC);
