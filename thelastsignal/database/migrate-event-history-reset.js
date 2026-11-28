const Database = require("better-sqlite3");
const fs = require("node:fs");
const path = require("node:path");

const PRODUCTION_DATABASE = path.join(__dirname, "lastsignal.db");
const REQUIRED_ACTIONS = ["START", "PAUSE", "RESUME", "END", "REOPEN", "RESET"];

function tableDefinition(db) {
    return db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'event_state_history'").get()?.sql || null;
}

function permitsAllActions(sql) {
    const check = sql.match(/CHECK\s*\(\s*action\s+IN\s*\(([^)]*)\)\s*\)/i);
    if (!check) return false;
    const actions = new Set([...check[1].matchAll(/'([^']+)'/g)].map((match) => match[1].toUpperCase()));
    return REQUIRED_ACTIONS.every((action) => actions.has(action));
}

function migrateEventHistory(db, log = console) {
    const beforeSql = tableDefinition(db);
    if (!beforeSql) throw new Error("event_state_history table was not found; no changes made.");
    const beforeCount = db.prepare("SELECT COUNT(*) AS count FROM event_state_history").get().count;
    log.log(`Before table SQL:\n${beforeSql}`);
    log.log(`Before row count: ${beforeCount}`);

    if (!permitsAllActions(beforeSql)) {
        const columns = db.prepare("PRAGMA table_info(event_state_history)").all().map((column) => column.name);
        const expected = ["id", "event_id", "action", "actor_type", "created_at"];
        if (expected.some((column) => !columns.includes(column))) {
            throw new Error("event_state_history has an unexpected schema; no changes made.");
        }
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='event_state_history_reset_migration'").get()) {
            throw new Error("Migration staging table already exists; no changes made.");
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
                    CREATE TABLE event_state_history_reset_migration (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        event_id TEXT NOT NULL REFERENCES events(id),
                        action TEXT NOT NULL CHECK (action IN ('START', 'PAUSE', 'RESUME', 'END', 'REOPEN', 'RESET')),
                        actor_type TEXT NOT NULL DEFAULT 'ADMIN' CHECK (actor_type IN ('ADMIN', 'SYSTEM')),
                        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                    INSERT INTO event_state_history_reset_migration (id, event_id, action, actor_type, created_at)
                    SELECT id, event_id, action, actor_type, created_at FROM event_state_history ORDER BY id;
                    DROP TABLE event_state_history;
                    ALTER TABLE event_state_history_reset_migration RENAME TO event_state_history;
                `);
                for (const sql of indexes) db.exec(sql);
                db.exec("CREATE INDEX IF NOT EXISTS idx_event_history_event ON event_state_history(event_id, id)");

                const copiedSequence = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'event_state_history'").get()?.seq || 0;
                const sequence = Math.max(previousSequence, copiedSequence);
                const result = db.prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = 'event_state_history'").run(sequence);
                if (result.changes === 0) {
                    db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('event_state_history', ?)").run(sequence);
                }
                const violations = db.pragma("foreign_key_check");
                if (violations.length) throw new Error(`foreign_key_check failed (${violations.length} violation(s)); transaction rolled back.`);
            }).immediate();
        } finally {
            db.pragma("foreign_keys = ON");
        }
    }

    const afterSql = tableDefinition(db);
    const afterCount = db.prepare("SELECT COUNT(*) AS count FROM event_state_history").get().count;
    const foreignKeyViolations = db.pragma("foreign_key_check");
    const foreignKeysEnabled = db.pragma("foreign_keys")[0].foreign_keys === 1;
    if (!permitsAllActions(afterSql)) throw new Error("Final action CHECK constraint verification failed.");
    if (afterCount !== beforeCount) throw new Error(`Row count changed (${beforeCount} to ${afterCount}); verification failed.`);
    if (foreignKeyViolations.length || !foreignKeysEnabled) throw new Error("Final foreign-key verification failed.");
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_event_history_event' AND tbl_name='event_state_history'").get()) {
        throw new Error("Required event history index verification failed.");
    }

    log.log(`After table SQL:\n${afterSql}`);
    log.log(`After row count: ${afterCount}`);
    log.log(`foreign_key_check: ${foreignKeyViolations.length} violation(s); foreign_keys enabled: ${foreignKeysEnabled}`);
    log.log(permitsAllActions(afterSql) ? "Action CHECK verification: all six actions are permitted." : "Action CHECK verification failed.");
    log.log(beforeSql === afterSql ? "Migration status: already current; no schema changes made." : "Migration status: schema rebuilt successfully.");
    return beforeSql !== afterSql;
}

function runProductionMigration() {
    if (!process.argv.includes("--connections-closed")) {
        throw new Error("Stop the application and close every database connection, then rerun with --connections-closed to confirm this prerequisite.");
    }
    if (!fs.existsSync(PRODUCTION_DATABASE)) {
        throw new Error(`Production database was not found: ${PRODUCTION_DATABASE}`);
    }
    console.log(`Target database (fixed path; DATABASE_PATH is ignored): ${PRODUCTION_DATABASE}`);
    const db = new Database(PRODUCTION_DATABASE, { fileMustExist: true, timeout: 0 });
    try {
        return migrateEventHistory(db);
    } finally {
        db.close();
    }
}

if (require.main === module) {
    try {
        runProductionMigration();
    } catch (error) {
        console.error(`Migration failed: ${error.message}`);
        process.exitCode = 1;
    }
}

module.exports = { migrateEventHistory, permitsAllActions, runProductionMigration };
