CREATE TABLE IF NOT EXISTS promotion_schedule_agent (
    id INTEGER PRIMARY KEY CHECK(id=1),
    seen_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS promotion_schedule_runs (
    business_date TEXT NOT NULL,
    channel TEXT NOT NULL CHECK(channel IN ('fast','standard')),
    start_ms INTEGER NOT NULL,
    end_ms INTEGER NOT NULL,
    initial_fen INTEGER NOT NULL CHECK(initial_fen>=0),
    request_id TEXT NOT NULL UNIQUE,
    PRIMARY KEY(business_date,channel,start_ms)
);
