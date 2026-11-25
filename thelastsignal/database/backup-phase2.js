const Database = require("better-sqlite3");
const path = require("path");
const fs = require("fs");

(async () => {
    const sourcePath = path.join(__dirname, "lastsignal.db");
    const backupDir = path.join("C:", "Users", "gauth", "AppData", "Local", "Temp", "opencode", `thelastsignal-backup-phase2-${Date.now()}`);
    fs.mkdirSync(backupDir, { recursive: true });
    const backupPath = path.join(backupDir, "lastsignal.db");

    // Open source read-only so no active writes conflict during backup
    const sourceDb = new Database(sourcePath, { readonly: true });

    // backup() receives the destination file path (string); its returned Promise is awaited
    await sourceDb.backup(backupPath);
    sourceDb.close();

    // Verify the backup independently
    const verifyDb = new Database(backupPath, { readonly: true });

    const tables = verifyDb.prepare(`
        SELECT name
        FROM sqlite_master
        WHERE type = 'table'
        AND name NOT LIKE 'sqlite_%'
        ORDER BY name
    `).all();

    const questionCount = verifyDb.prepare("SELECT count(*) AS n FROM questions").get().n;
    const eventStatus = verifyDb.prepare("SELECT status FROM events WHERE id = ?").get("last-signal").status;
    const eqCount = verifyDb.prepare("SELECT count(*) AS n FROM event_questions WHERE event_id = ?").get("last-signal").n;

    verifyDb.close();

    if (tables.length !== 9) {
        throw new Error(`Backup verification failed: expected 9 tables, found ${tables.length}.`);
    }
    if (questionCount !== 6) {
        throw new Error(`Backup verification failed: expected 6 questions, found ${questionCount}.`);
    }
    if (eventStatus !== "DRAFT") {
        throw new Error(`Backup verification failed: expected DRAFT, found ${eventStatus}.`);
    }
    if (eqCount !== 6) {
        throw new Error(`Backup verification failed: expected 6 event_questions, found ${eqCount}.`);
    }

    console.log(`Backup created and verified:`);
    console.log(`  Location: ${backupPath}`);
    console.log(`  Tables: ${tables.length}`);
    console.log(`  Questions: ${questionCount}`);
    console.log(`  Event status: ${eventStatus}`);
    console.log(`  Event associations: ${eqCount}`);
})().catch((error) => {
    console.error("BACKUP FAILED:", error.message);
    process.exitCode = 1;
});
