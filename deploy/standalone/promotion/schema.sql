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

-- Both channel lookups must be able to stop at the first matching command.
CREATE INDEX IF NOT EXISTS idx_promotion_channel_latest
    ON promotion_commands(channel,business_date DESC,requested_ms DESC);

CREATE TABLE IF NOT EXISTS promotion_collector_binding (
    id INTEGER PRIMARY KEY CHECK(id=1),
    fingerprint TEXT NOT NULL CHECK(length(fingerprint)=64 AND fingerprint NOT GLOB '*[^a-f0-9]*'),
    revision TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS promotion_controller_binding (
    id INTEGER PRIMARY KEY CHECK(id=1),
    fingerprint TEXT NOT NULL CHECK(length(fingerprint)=64 AND fingerprint NOT GLOB '*[^a-f0-9]*'),
    revision TEXT NOT NULL
);

-- A newly paired controller must report its own two heartbeats before it appears online.
CREATE TRIGGER IF NOT EXISTS promotion_controller_reset AFTER INSERT ON promotion_controller_binding
BEGIN
    DELETE FROM promotion_control_agent WHERE id=1;
    DELETE FROM promotion_schedule_agent WHERE id=1;
END;

-- One pending check per plan. A save during a merchant read waits for the next lease.
CREATE TABLE IF NOT EXISTS promotion_rechecks (
    business_date TEXT NOT NULL,
    channel TEXT NOT NULL CHECK(channel IN ('fast','standard')),
    revision TEXT NOT NULL,
    saved_ms INTEGER NOT NULL,
    prior_lease TEXT,
    PRIMARY KEY (business_date,channel)
);

-- Keep the decision separate from delivery errors and subsequent draft edits.
CREATE TABLE IF NOT EXISTS promotion_pause_reasons (
    request_id TEXT PRIMARY KEY REFERENCES promotion_commands(request_id),
    reason TEXT NOT NULL,
    used_fen INTEGER,
    limit_fen INTEGER,
    slot_end TEXT
);

-- On restart the latest balance for the pre-click check can differ from the
-- original slot baseline used to enforce the budget.
CREATE TABLE IF NOT EXISTS promotion_restart_readings (
    request_id TEXT PRIMARY KEY REFERENCES promotion_commands(request_id),
    spent_fen INTEGER NOT NULL CHECK(spent_fen>=0)
);

-- Independent of the miniDesktop payload, replaced in one write after validation.
CREATE TABLE IF NOT EXISTS promotion_redemptions (
    id INTEGER PRIMARY KEY CHECK (id=1),
    as_of TEXT NOT NULL,
    payload TEXT NOT NULL CHECK (json_valid(payload))
);
