const assert = require("node:assert/strict");
const Database = require("better-sqlite3");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { migrateEventHistory, permitsAllActions } = require("./database/migrate-event-history-reset");

let passed = 0;
function check(condition, description) {
    console.log(`  ${condition ? "PASS" : "FAIL"}: ${description}`);
    assert.ok(condition, description);
    passed++;
}

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "lastsignal-event-history-reset-"));
const db = new Database(path.join(testDir, "isolated.db"));
try {
    db.pragma("foreign_keys = ON");
    db.exec(`
        CREATE TABLE events (id TEXT PRIMARY KEY);
        INSERT INTO events VALUES ('last-signal');
        CREATE TABLE event_state_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            event_id TEXT NOT NULL REFERENCES events(id),
            action TEXT NOT NULL CHECK (action IN ('START', 'PAUSE', 'RESUME', 'END')),
            actor_type TEXT NOT NULL DEFAULT 'ADMIN' CHECK (actor_type IN ('ADMIN', 'SYSTEM')),
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX idx_event_history_event ON event_state_history(event_id, id);
        INSERT INTO event_state_history (id,event_id,action,actor_type,created_at) VALUES
          (3,'last-signal','START','ADMIN','2031-02-03T04:05:06.000Z'),
          (9,'last-signal','END','SYSTEM','2031-02-03T04:15:06.000Z');
        UPDATE sqlite_sequence SET seq=14 WHERE name='event_state_history';
    `);
    const beforeRows = db.prepare("SELECT id,event_id,action,actor_type,created_at FROM event_state_history ORDER BY id").all();
    const output = { log() {} };
    check(migrateEventHistory(db, output) === true, "Outdated history action constraint is migrated");
    const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='event_state_history'").get().sql;
    check(permitsAllActions(sql), "Replacement constraint permits all six lifecycle actions");
    check(JSON.stringify(db.prepare("SELECT id,event_id,action,actor_type,created_at FROM event_state_history ORDER BY id").all()) === JSON.stringify(beforeRows),
        "Every history field and ID remains unchanged");
    check(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='event_state_history'").get().seq === 14,
        "AUTOINCREMENT high-water mark is preserved");
    check(Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_event_history_event'").get()),
        "Required event history index is preserved");
    check(db.pragma("foreign_key_check").length === 0 && db.pragma("foreign_keys")[0].foreign_keys === 1,
        "Foreign keys pass validation and enforcement is restored");
    db.prepare("INSERT INTO event_state_history (event_id,action,actor_type,created_at) VALUES ('last-signal','RESET','ADMIN','2031-02-03T04:20:00.000Z')").run();
    check(db.prepare("SELECT id FROM event_state_history WHERE action='RESET'").get().id === 15,
        "RESET is accepted and AUTOINCREMENT continues above the preserved sequence");
    const currentRows = db.prepare("SELECT id,event_id,action,actor_type,created_at FROM event_state_history ORDER BY id").all();
    check(migrateEventHistory(db, output) === false && JSON.stringify(db.prepare("SELECT id,event_id,action,actor_type,created_at FROM event_state_history ORDER BY id").all()) === JSON.stringify(currentRows),
        "A second migration run is a no-op and preserves rows");

    db.exec(`
        CREATE TABLE current_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            event_id TEXT NOT NULL REFERENCES events(id),
            action TEXT NOT NULL CHECK (action IN ('START','PAUSE','RESUME','END','REOPEN','RESET')),
            actor_type TEXT NOT NULL DEFAULT 'ADMIN' CHECK (actor_type IN ('ADMIN','SYSTEM')),
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
    `);
    const beforeAlreadyCurrent = db.prepare("SELECT sql FROM sqlite_master WHERE name='current_history'").get().sql;
    check(permitsAllActions(beforeAlreadyCurrent), "Current-schema detection recognizes all six actions");

    const rollbackDb = new Database(path.join(testDir, "rollback.db"));
    try {
        rollbackDb.exec(`
            CREATE TABLE events (id TEXT PRIMARY KEY);
            CREATE TABLE event_state_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_id TEXT NOT NULL REFERENCES events(id),
                action TEXT NOT NULL CHECK (action IN ('START', 'PAUSE', 'RESUME', 'END')),
                actor_type TEXT NOT NULL DEFAULT 'ADMIN' CHECK (actor_type IN ('ADMIN', 'SYSTEM')),
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
        `);
        rollbackDb.pragma("foreign_keys = OFF");
        rollbackDb.prepare("INSERT INTO event_state_history (id,event_id,action,actor_type,created_at) VALUES (41,'missing-event','END','ADMIN','2032-01-01T00:00:00.000Z')").run();
        rollbackDb.pragma("foreign_keys = ON");
        const beforeRollbackSql = rollbackDb.prepare("SELECT sql FROM sqlite_master WHERE name='event_state_history'").get().sql;
        const beforeRollbackRows = rollbackDb.prepare("SELECT id,event_id,action,actor_type,created_at FROM event_state_history").all();
        assert.throws(() => migrateEventHistory(rollbackDb, output), /foreign_key_check failed/);
        check(rollbackDb.prepare("SELECT sql FROM sqlite_master WHERE name='event_state_history'").get().sql === beforeRollbackSql
            && JSON.stringify(rollbackDb.prepare("SELECT id,event_id,action,actor_type,created_at FROM event_state_history").all()) === JSON.stringify(beforeRollbackRows),
        "Foreign-key validation failure rolls back the table rebuild and preserves existing rows");
        check(rollbackDb.pragma("foreign_keys")[0].foreign_keys === 1,
            "Foreign-key enforcement is restored after rollback");
    } finally {
        rollbackDb.close();
    }

    console.log(`\n=== RESULTS: ${passed} passed, 0 failed ===`);
} finally {
    db.close();
    const resolved = path.resolve(testDir);
    const temp = path.resolve(os.tmpdir());
    if (resolved.startsWith(`${temp}${path.sep}`) && path.basename(resolved).startsWith("lastsignal-event-history-reset-")) {
        fs.rmSync(resolved, { recursive: true, force: true });
    }
}
