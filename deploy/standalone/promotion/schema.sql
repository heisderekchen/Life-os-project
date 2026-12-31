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
    channel TEXT NOT NULL CHECK(channel IN ('fast','standard','massage_morning','massage_midday','massage_evening','fascia','spa')),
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
    channel TEXT NOT NULL CHECK(channel IN ('fast','standard','massage_morning','massage_midday','massage_evening','fascia','spa')),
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

-- Approval belongs to one controller pairing, never to a future replacement.
CREATE TABLE IF NOT EXISTS promotion_multi_grant (
    id INTEGER PRIMARY KEY CHECK(id=1) REFERENCES promotion_controller_binding(id) ON DELETE CASCADE,
    revision TEXT NOT NULL,
    approved_ms INTEGER NOT NULL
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
    channel TEXT NOT NULL CHECK(channel IN ('fast','standard','massage_morning','massage_midday','massage_evening','fascia','spa')),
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

-- Only the last two completed collector leases are evidence for resuming a
-- stale-data stop. The source and verification are committed in one transaction.
CREATE TABLE IF NOT EXISTS promotion_recovery_reads (
    request_id TEXT PRIMARY KEY NOT NULL,
    requested_ms INTEGER NOT NULL,
    captured_ms INTEGER NOT NULL UNIQUE,
    facts TEXT NOT NULL CHECK(json_valid(facts))
);
CREATE TRIGGER IF NOT EXISTS promotion_recovery_verified
AFTER UPDATE OF state ON promotion_verification
WHEN OLD.state='running' AND NEW.state='verified' AND OLD.request_id=NEW.request_id
BEGIN
    INSERT INTO promotion_recovery_reads
    SELECT NEW.request_id, NEW.requested_ms, captured_at,
        json_object('fast', json_object('last',json_extract(payload,'$.flows[0].last'),
            'state',json_extract(payload,'$.flows[0].state'),
            'status',json_extract(payload,'$.flows[0].metrics.status'),
            'spent',json_extract(payload,'$.flows[0].metrics.spent'),
            'budget',json_extract(payload,'$.flows[0].metrics.budget')),
            'standard',json_object('last',json_extract(payload,'$.flows[1].last'),
            'state',json_extract(payload,'$.flows[1].state'),
            'status',json_extract(payload,'$.flows[1].metrics.status'),
            'spent',json_extract(payload,'$.flows[1].metrics.spent'),
            'budget',json_extract(payload,'$.flows[1].metrics.budget')))
    FROM daily_operations_source WHERE id=1 AND json_extract(payload,'$.verificationId')=NEW.request_id;
    DELETE FROM promotion_recovery_reads WHERE captured_ms NOT IN (
        SELECT captured_ms FROM promotion_recovery_reads ORDER BY captured_ms DESC LIMIT 2);
END;
CREATE TRIGGER IF NOT EXISTS promotion_recovery_reset
AFTER UPDATE ON promotion_verification
WHEN NEW.state='failed' OR (OLD.state='running' AND OLD.request_id<>NEW.request_id)
BEGIN
    DELETE FROM promotion_recovery_reads;
END;
CREATE TRIGGER IF NOT EXISTS promotion_recovery_import
AFTER UPDATE OF payload ON daily_operations_source
WHEN json_extract(NEW.payload,'$.verificationId') IS NULL
BEGIN
    DELETE FROM promotion_recovery_reads;
END;

-- A verified stale stop can authorize at most one automatic recovery.
CREATE TABLE IF NOT EXISTS promotion_recovery_starts (
    pause_id TEXT NOT NULL PRIMARY KEY REFERENCES promotion_commands(request_id),
    request_id TEXT UNIQUE REFERENCES promotion_commands(request_id),
    confirmed INTEGER NOT NULL DEFAULT 0 CHECK(confirmed IN (0,1)),
    first_read TEXT,
    second_read TEXT
);

-- Once the merchant has been seen active again, a later pause belongs to
-- someone else. Do not re-use an older stop even if polling missed the change.
CREATE TRIGGER IF NOT EXISTS promotion_recovery_superseded
AFTER UPDATE OF payload ON daily_operations_source
BEGIN
    UPDATE promotion_recovery_starts SET confirmed=0
    WHERE confirmed=1 AND request_id IS NULL AND pause_id IN (
        SELECT request_id FROM promotion_commands
        WHERE business_date=json_extract(NEW.payload,'$.day') AND completed_ms<NEW.captured_at
        AND json_extract(NEW.payload,CASE channel WHEN 'fast' THEN '$.flows[0].metrics.status'
            ELSE '$.flows[1].metrics.status' END) IN ('推广中','已结束'));
END;

-- Independent of the current verification and the collector's rolling window.
CREATE TABLE IF NOT EXISTS promotion_ad_history (
    business_date TEXT NOT NULL,
    channel TEXT NOT NULL CHECK (channel IN ('fast','standard','massage_morning','massage_midday','massage_evening','fascia','spa')),
    series TEXT NOT NULL CHECK (json_valid(series)),
    PRIMARY KEY (business_date,channel)
) WITHOUT ROWID;

-- Staged changes never participate in a scheduler poll.
CREATE TABLE IF NOT EXISTS promotion_group_drafts (
    business_date TEXT PRIMARY KEY,
    revision TEXT NOT NULL,
    plan TEXT NOT NULL CHECK(json_valid(plan))
);
