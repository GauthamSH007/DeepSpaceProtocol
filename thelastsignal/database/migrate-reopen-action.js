const Database = require("better-sqlite3");
const path = require("path");
const fs = require("fs");

function migrateEventHistory(db) {
    const table = db.prepare(`
        SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'event_state_history'
    `).get();
    if (!table) throw new Error("event_state_history table was not found.");
    if (/\bREOPEN\b/i.test(table.sql) && /\bRESET\b/i.test(table.sql)) return false;

    const columns = db.prepare("PRAGMA table_info(event_state_history)").all().map((column) => column.name);
    const expected = ["id", "event_id", "action", "actor_type", "created_at"];
    if (expected.some((column) => !columns.includes(column))) {
        throw new Error("event_state_history has an unexpected schema; migration stopped without changes.");
    }

    const indexes = db.prepare(`
        SELECT sql FROM sqlite_master
        WHERE type = 'index' AND tbl_name = 'event_state_history' AND sql IS NOT NULL
        ORDER BY name
    `).all().map((row) => row.sql);
    const previousSequence = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'event_state_history'").get()?.seq || 0;

    db.pragma("foreign_keys = OFF");
    try {
        db.transaction(() => {
            db.exec(`
                CREATE TABLE event_state_history_reopen_migration (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    event_id TEXT NOT NULL REFERENCES events(id),
                    action TEXT NOT NULL
                        CHECK (action IN ('START', 'PAUSE', 'RESUME', 'END', 'REOPEN', 'RESET')),
                    actor_type TEXT NOT NULL DEFAULT 'ADMIN'
                        CHECK (actor_type IN ('ADMIN', 'SYSTEM')),
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );

                INSERT INTO event_state_history_reopen_migration (id, event_id, action, actor_type, created_at)
                SELECT id, event_id, action, actor_type, created_at FROM event_state_history ORDER BY id;

                DROP TABLE event_state_history;
                ALTER TABLE event_state_history_reopen_migration RENAME TO event_state_history;
            `);
            for (const sql of indexes) db.exec(sql);
            const copiedSequence = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'event_state_history'").get()?.seq || 0;
            const sequence = Math.max(previousSequence, copiedSequence);
            const sequenceUpdate = db.prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = 'event_state_history'").run(sequence);
            if (sequenceUpdate.changes === 0) {
                db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('event_state_history', ?)").run(sequence);
            }
            const violations = db.pragma("foreign_key_check");
            if (violations.length) throw new Error("Foreign key check failed; migration rolled back.");
        }).immediate();
    } finally {
        db.pragma("foreign_keys = ON");
    }
    return true;
}

function migrateDatabase(databasePath) {
    if (typeof databasePath !== "string" || !databasePath.trim()) {
        throw new Error("An explicit database path is required. Usage: node database/migrate-reopen-action.js <database-path>");
    }
    const resolvedPath = path.resolve(databasePath);
    if (!fs.existsSync(resolvedPath)) {
        throw new Error(`Database file does not exist: ${resolvedPath}`);
    }
    const db = new Database(resolvedPath, { fileMustExist: true });
    try {
        const changed = migrateEventHistory(db);
        console.log(changed
            ? "Migration complete: event_state_history now permits REOPEN and RESET."
            : "No migration needed: REOPEN and RESET are already permitted.");
        return changed;
    } finally {
        db.close();
    }
}

if (require.main === module) {
    try {
        const databasePath = process.argv[2];
        if (!databasePath) {
            throw new Error("An explicit database path is required. Usage: node database/migrate-reopen-action.js <database-path>");
        }
        migrateDatabase(databasePath);
    } catch (error) {
        console.error(`Migration failed: ${error.message}`);
        process.exitCode = 1;
    }
}

module.exports = { migrateEventHistory, migrateDatabase };
