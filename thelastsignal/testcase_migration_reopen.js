const assert = require("node:assert/strict");
const Database = require("better-sqlite3");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { migrateEventHistory } = require("./database/migrate-reopen-action");

let passed = 0;
let failed = 0;
function check(condition, description) {
    console.log(`  ${condition ? "PASS" : "FAIL"}: ${description}`);
    if (condition) passed++; else failed++;
    assert.ok(condition, description);
}

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "lastsignal-migration-test-"));
const file = path.join(testDir, "legacy.db");
const db = new Database(file);
try {
    db.pragma("foreign_keys = ON");
    db.exec(`
        CREATE TABLE events (id TEXT PRIMARY KEY);
        INSERT INTO events (id) VALUES ('last-signal');
        CREATE TABLE event_state_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            event_id TEXT NOT NULL REFERENCES events(id),
            action TEXT NOT NULL CHECK (action IN ('START', 'PAUSE', 'RESUME', 'END')),
            actor_type TEXT NOT NULL DEFAULT 'ADMIN' CHECK (actor_type IN ('ADMIN', 'SYSTEM')),
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX idx_event_history_event ON event_state_history(event_id, id);
        INSERT INTO event_state_history (event_id, action, actor_type, created_at)
        VALUES ('last-signal', 'START', 'ADMIN', '2030-01-01T10:00:00.000Z');
        INSERT INTO event_state_history (event_id, action, actor_type, created_at)
        VALUES ('last-signal', 'END', 'SYSTEM', '2030-01-01T10:10:00.000Z');
    `);
    db.prepare("UPDATE sqlite_sequence SET seq = 12 WHERE name = 'event_state_history'").run();

    check(migrateEventHistory(db) === true, "Legacy history CHECK is rebuilt to permit REOPEN and RESET");
    const preserved = db.prepare("SELECT id, event_id, action, actor_type, created_at FROM event_state_history ORDER BY id").all();
    check(preserved.length === 2 && preserved[0].action === "START" && preserved[1].actor_type === "SYSTEM",
        "All existing history rows and ids are preserved");
    check(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='event_state_history'").get().seq === 12,
        "AUTOINCREMENT sequence high-water mark is preserved");
    check(db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_event_history_event'").get() !== undefined,
        "Existing event history index is preserved");
    check(db.pragma("foreign_key_check").length === 0 && db.pragma("foreign_keys")[0].foreign_keys === 1,
        "Foreign key integrity remains valid and enforcement is restored");

    db.prepare(`INSERT INTO event_state_history (event_id, action, actor_type, created_at)
        VALUES ('last-signal', 'REOPEN', 'ADMIN', '2030-01-01T10:30:00.000Z')`).run();
    check(db.prepare("SELECT id FROM event_state_history WHERE action='REOPEN'").get().id === 13,
        "Migrated table accepts a REOPEN / ADMIN history row");
    db.prepare(`INSERT INTO event_state_history (event_id, action, actor_type, created_at)
        VALUES ('last-signal', 'RESET', 'ADMIN', '2030-01-01T10:40:00.000Z')`).run();
    check(db.prepare("SELECT id FROM event_state_history WHERE action='RESET'").get().id === 14,
        "Migrated table accepts a RESET / ADMIN history row");
    check(migrateEventHistory(db) === false && db.prepare("SELECT count(*) n FROM event_state_history").get().n === 4,
        "Migration is idempotent and leaves rows unchanged on a second run");

    let invalidActionRejected = false;
    try { db.prepare("INSERT INTO event_state_history (event_id, action) VALUES ('last-signal', 'BOGUS')").run(); }
    catch (_) { invalidActionRejected = true; }
    check(invalidActionRejected, "Action CHECK constraint still rejects unknown values");
    console.log(`\n=== RESULTS: ${passed} passed, ${failed} failed ===`);
    if (failed) process.exitCode = 1;
} finally {
    db.close();
    const resolved = path.resolve(testDir);
    const temp = path.resolve(os.tmpdir());
    if (resolved.startsWith(`${temp}${path.sep}`) && path.basename(resolved).startsWith("lastsignal-migration-test-")) {
        fs.rmSync(resolved, { recursive: true, force: true });
    }
}
