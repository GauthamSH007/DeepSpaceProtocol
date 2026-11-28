
PRAGMA foreign_keys = ON;

-- 1. EVENTS
CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'DRAFT'
        CHECK (status IN ('DRAFT', 'ACTIVE', 'PAUSED', 'ENDED')),
    started_at TEXT,
    paused_at TEXT,
    ended_at TEXT,
    winner_event_participant_id TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 2. PARTICIPANTS
CREATE TABLE IF NOT EXISTS participants (
    id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL
        CHECK (length(trim(full_name)) > 0),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 3. EVENT PARTICIPANTS
CREATE TABLE IF NOT EXISTS event_participants (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES events(id),
    participant_id TEXT NOT NULL REFERENCES participants(id),
    access_id TEXT NOT NULL,
    registered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (event_id, participant_id),
    UNIQUE (event_id, access_id)
);

-- 4. QUESTIONS
CREATE TABLE IF NOT EXISTS questions (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    prompt TEXT NOT NULL,
    accepted_answers TEXT NOT NULL
        CHECK (json_valid(accepted_answers)),
    story TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 5. EVENT QUESTIONS
CREATE TABLE IF NOT EXISTS event_questions (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES events(id),
    question_id TEXT NOT NULL REFERENCES questions(id),
    sequence_number INTEGER NOT NULL
        CHECK (sequence_number > 0),
    UNIQUE (event_id, question_id),
    UNIQUE (event_id, sequence_number)
);

-- 6. ATTEMPTS
CREATE TABLE IF NOT EXISTS attempts (
    id TEXT PRIMARY KEY,
    event_participant_id TEXT NOT NULL
        REFERENCES event_participants(id),
    current_level INTEGER NOT NULL DEFAULT 0
        CHECK (current_level >= 0),
    status TEXT NOT NULL DEFAULT 'IN_PROGRESS'
        CHECK (status IN ('IN_PROGRESS', 'COMPLETED')),
    started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at TEXT,
    duration_seconds INTEGER
        CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
    session_token_hash TEXT UNIQUE,
    last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (event_participant_id),
    CHECK (
        (status = 'IN_PROGRESS' AND completed_at IS NULL)
        OR
        (status = 'COMPLETED' AND completed_at IS NOT NULL)
    )
);

-- 7. SUBMISSIONS
CREATE TABLE IF NOT EXISTS submissions (
    id TEXT PRIMARY KEY,
    attempt_id TEXT NOT NULL REFERENCES attempts(id),
    question_id TEXT NOT NULL REFERENCES questions(id),
    submitted_answer TEXT NOT NULL,
    normalized_answer TEXT NOT NULL,
    is_correct INTEGER NOT NULL
        CHECK (is_correct IN (0, 1)),
    idempotency_key TEXT NOT NULL,
    submitted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (attempt_id, idempotency_key)
);

-- 8. EVENT STATE HISTORY
CREATE TABLE IF NOT EXISTS event_state_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id TEXT NOT NULL REFERENCES events(id),
    action TEXT NOT NULL
        CHECK (action IN ('START', 'PAUSE', 'RESUME', 'END', 'REOPEN', 'RESET')),
    actor_type TEXT NOT NULL DEFAULT 'ADMIN'
        CHECK (actor_type IN ('ADMIN', 'SYSTEM')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- INDEXES
CREATE INDEX IF NOT EXISTS idx_event_participants_event
    ON event_participants(event_id);

CREATE INDEX IF NOT EXISTS idx_attempts_status
    ON attempts(status);

CREATE INDEX IF NOT EXISTS idx_submissions_attempt
    ON submissions(attempt_id);

CREATE INDEX IF NOT EXISTS idx_event_history_event
    ON event_state_history(event_id, id);

CREATE INDEX IF NOT EXISTS idx_event_questions_order
    ON event_questions(event_id, sequence_number);

-- 9. ADMIN SESSIONS
CREATE TABLE IF NOT EXISTS admin_sessions (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_expiry
    ON admin_sessions(expires_at);
