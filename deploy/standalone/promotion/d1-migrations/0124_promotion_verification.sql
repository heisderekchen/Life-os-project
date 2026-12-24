-- One shared, expiring request. Only the authenticated collector may claim it.
CREATE TABLE IF NOT EXISTS promotion_verification (
    id INTEGER PRIMARY KEY CHECK (id=1),
    business_date TEXT NOT NULL,
    request_id TEXT NOT NULL,
    requested_ms INTEGER NOT NULL,
    trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('manual','scheduled')),
    last_poll_ms INTEGER,
    state TEXT NOT NULL CHECK (state IN ('queued','running','failed','verified'))
);
