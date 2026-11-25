const db = require("./database/db");

db.prepare("DELETE FROM submissions").run();
db.prepare("DELETE FROM attempts").run();
db.prepare("DELETE FROM event_participants WHERE event_id = ?").run("last-signal");
db.prepare("DELETE FROM participants WHERE full_name LIKE ?").run("Phase6%");
db.prepare("DELETE FROM participants WHERE full_name = ?").run("Test Alpha");
db.prepare("DELETE FROM participants WHERE full_name = ?").run("Concurrent A");
db.prepare("DELETE FROM participants WHERE full_name = ?").run("Concurrent B");
db.prepare("DELETE FROM participants WHERE full_name = ?").run("Rollback Test");
db.prepare("DELETE FROM participants WHERE full_name LIKE ?").run("Post%");
db.prepare("DELETE FROM participants WHERE full_name LIKE ?").run("History%");
db.prepare("DELETE FROM event_state_history WHERE event_id = ?").run("last-signal");
db.prepare("UPDATE events SET status = 'DRAFT', started_at = NULL, paused_at = NULL, ended_at = NULL WHERE id = ?").run("last-signal");
db.prepare("DELETE FROM admin_sessions").run();

console.log("Database reset complete.");
console.log("Event status:", db.prepare("SELECT status FROM events WHERE id = ?").get("last-signal").status);
console.log("Participants:", db.prepare("SELECT count(*) AS n FROM participants").get().n);
db.close();
