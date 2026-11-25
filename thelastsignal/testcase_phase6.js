const { randomUUID } = require("crypto");
const db = require("./database/db");
const { createAdminSession, deleteAdminSession } = require("./services/admin-auth");
const { calculatePauseAwareDuration } = require("./services/duration-calculation");

const EVENT_ID = "last-signal";

let passed = 0;
let failed = 0;

function assert(condition, message) {
    if (condition) {
        console.log(`  PASS: ${message}`);
        passed++;
    } else {
        console.log(`  FAIL: ${message}`);
        failed++;
    }
}

async function fetchRaw(path, options = {}) {
    const headers = { "Content-Type": "application/json", ...options.headers };
    const response = await fetch(`http://localhost:3000${path}`, { ...options, headers });
    const text = await response.text();
    let body = null;
    try { body = JSON.parse(text); } catch (e) { body = text; }
    const setCookie = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
    return { status: response.status, body, setCookie };
}

function extractCookie(setCookie) {
    for (const cookie of setCookie) {
        const m = cookie.match(/^tls_participant_session=([^;]+)/);
        if (m) return m[1];
    }
    return null;
}

async function fetchWithCookie(path, options = {}, cookie = null) {
    const headers = { "Content-Type": "application/json", ...options.headers };
    if (cookie) headers.Cookie = `tls_participant_session=${cookie}`;
    const response = await fetch(`http://localhost:3000${path}`, { ...options, headers });
    const text = await response.text();
    let body = null;
    try { body = JSON.parse(text); } catch (e) { body = text; }
    return { status: response.status, body };
}

async function fetchAdmin(path, options = {}, token = null) {
    const headers = { "Content-Type": "application/json", ...options.headers };
    if (token) headers.Cookie = `tls_admin_session=${token}`;
    const response = await fetch(`http://localhost:3000${path}`, { ...options, headers });
    const text = await response.text();
    let body = null;
    try { body = JSON.parse(text); } catch (e) { body = text; }
    return { status: response.status, body };
}

function insertHistoryRecord(action, actorType, timestamp) {
    db.prepare(`
        INSERT INTO event_state_history (event_id, action, actor_type, created_at)
        VALUES (?, ?, ?, ?)
    `).run(EVENT_ID, action, actorType, timestamp);
}

function registerParticipant(accessId, fullName) {
    const participantId = randomUUID();
    const epId = randomUUID();
    db.prepare(`INSERT INTO participants (id, full_name, created_at) VALUES (?, ?, CURRENT_TIMESTAMP)`)
        .run(participantId, fullName);
    db.prepare(`INSERT INTO event_participants (id, event_id, participant_id, access_id, registered_at) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)`)
        .run(epId, EVENT_ID, participantId, accessId);
    return { participantId, epId };
}

// All timestamps derived from a single base time for consistency
const BASE = Date.now();
function iso(msOffset) {
    return new Date(BASE + msOffset).toISOString();
}

async function completeAllLevels(cookie) {
    let r = await fetchWithCookie("/api/participant/answer", { method: "POST", body: JSON.stringify({ answer: "HELP" }) }, cookie);
    if (r.status !== 200 || !r.body.correct) throw new Error(`Level 1 failed: ${JSON.stringify(r.body)}`);
    r = await fetchWithCookie("/api/participant/answer", { method: "POST", body: JSON.stringify({ answer: "A" }) }, cookie);
    if (r.status !== 200 || !r.body.correct) throw new Error(`Level 2 failed: ${JSON.stringify(r.body)}`);
    r = await fetchWithCookie("/api/participant/answer", { method: "POST", body: JSON.stringify({ answer: "S4" }) }, cookie);
    if (r.status !== 200 || !r.body.correct) throw new Error(`Level 3 failed: ${JSON.stringify(r.body)}`);
    r = await fetchWithCookie("/api/participant/answer", { method: "POST", body: JSON.stringify({ answer: "6KHZ" }) }, cookie);
    if (r.status !== 200 || !r.body.correct) throw new Error(`Level 4 failed: ${JSON.stringify(r.body)}`);
    r = await fetchWithCookie("/api/participant/answer", { method: "POST", body: JSON.stringify({ answer: "500OHM" }) }, cookie);
    if (r.status !== 200 || !r.body.correct) throw new Error(`Level 5 failed: ${JSON.stringify(r.body)}`);
    r = await fetchWithCookie("/api/participant/answer", { method: "POST", body: JSON.stringify({ answer: "3000MV" }) }, cookie);
    if (r.status !== 200 || !r.body.correct) throw new Error(`Level 6 failed: ${JSON.stringify(r.body)}`);
    r = await fetchWithCookie("/api/participant/answer", { method: "POST", body: JSON.stringify({ answer: "1.592KOHM" }) }, cookie);
    if (r.status !== 200 || !r.body.correct) throw new Error(`Level 7 failed: ${JSON.stringify(r.body)}`);
    r = await fetchWithCookie("/api/participant/answer", { method: "POST", body: JSON.stringify({ answer: "723HZ" }) }, cookie);
    return r;
}

function resetDb() {
    db.prepare("DELETE FROM submissions").run();
    db.prepare("DELETE FROM attempts").run();
    db.prepare("DELETE FROM event_participants WHERE event_id = ?").run(EVENT_ID);
    db.prepare("DELETE FROM participants WHERE full_name LIKE ?").run("Phase6%");
    db.prepare("DELETE FROM event_state_history WHERE event_id = ?").run(EVENT_ID);
    db.prepare(`UPDATE events SET status = 'DRAFT', started_at = NULL, paused_at = NULL, ended_at = NULL WHERE id = ?`).run(EVENT_ID);
}

async function run() {
    console.log("\n=== PHASE 6 — EVENT LIFECYCLE, PAUSE-AWARE TIMING, AUTO-COMPLETION ===\n");

    resetDb();

    const adminSession = createAdminSession();
    const adminToken = adminSession.sessionToken;

    // ========================================================================
    // GROUP 1: Duration stored on completion (single ACTIVE interval)
    // ========================================================================
    console.log("--- GROUP 1: Duration stored on completion ---");

    const p1 = registerParticipant("p6alpha", "Phase6 Alpha");
    const start1 = iso(-300000); // attempt started 5 minutes ago

    db.prepare(`UPDATE events SET status = 'ACTIVE', started_at = ? WHERE id = ?`).run(start1, EVENT_ID);
    insertHistoryRecord("START", "ADMIN", start1);

    // Create attempt directly with controlled started_at
    const crypto = require("crypto");
    const token1 = crypto.randomBytes(32).toString("hex");
    const tokenHash1 = crypto.createHash("sha256").update(token1).digest("hex");
    const a1Id = randomUUID();
    db.prepare(`INSERT INTO attempts (id, event_participant_id, current_level, status, started_at, created_at, session_token_hash) VALUES (?, ?, 0, 'IN_PROGRESS', ?, CURRENT_TIMESTAMP, ?)`)
        .run(a1Id, p1.epId, start1, tokenHash1);

    // Complete via API using the pre-created token
    const r1c = await completeAllLevels(token1);
    assert(r1c.status === 200, "Complete all levels returns 200");
    assert(r1c.body.completed === true, "Completed = true");
    assert(r1c.body.eventEnded === true, "Event auto-ended (only registered participant completed)");

    // Check duration was stored
    const attempt1 = db.prepare(`SELECT duration_seconds, completed_at FROM attempts WHERE id = ?`).get(a1Id);
    assert(attempt1.duration_seconds !== null, "duration_seconds stored");
    assert(attempt1.duration_seconds > 0, "duration_seconds > 0");
    // Started 5 minutes ago, completed now → ~300 seconds
    assert(attempt1.duration_seconds >= 280 && attempt1.duration_seconds <= 320, `Duration approximately 300s, got ${attempt1.duration_seconds}s`);
    console.log(`  Duration: ${attempt1.duration_seconds}s (expected ~300s)`);

    resetDb();

    // ========================================================================
    // GROUP 2: One pause/resume cycle — duration calculation
    // ========================================================================
    console.log("\n--- GROUP 2: One pause/resume cycle ---");

    const t0 = iso(0);   // event START
    const t1 = iso(60000); // participant starts (+1 min)
    const t2 = iso(180000); // event PAUSE (+3 min)
    const t3 = iso(300000); // event RESUME (+5 min)
    const t4 = iso(420000); // participant completes (+7 min)

    // Active time: t4 - t1 = 6 min = 360s
    // Paused time: t3 - t2 = 2 min = 120s
    // Duration: 360s - 120s = 240s

    db.prepare(`UPDATE events SET status = 'ACTIVE', started_at = ? WHERE id = ?`).run(t0, EVENT_ID);
    insertHistoryRecord("START", "ADMIN", t0);
    insertHistoryRecord("PAUSE", "ADMIN", t2);
    insertHistoryRecord("RESUME", "ADMIN", t3);

    const dur2 = calculatePauseAwareDuration(EVENT_ID, t1, t4);
    assert(dur2 === 240, `Duration with one pause: expected 240s, got ${dur2}s`);

    resetDb();

    // ========================================================================
    // GROUP 3: Multiple pause/resume cycles — duration calculation
    // ========================================================================
    console.log("\n--- GROUP 3: Multiple pause/resume cycles ---");

    const s3 = iso(0);   // attempt start
    const p1a = iso(60000); // pause 1
    const r1a = iso(120000); // resume 1
    const p2a = iso(240000); // pause 2
    const r2a = iso(360000); // resume 2
    const c3 = iso(480000); // complete

    db.prepare(`UPDATE events SET status = 'ACTIVE', started_at = ? WHERE id = ?`).run(s3, EVENT_ID);
    insertHistoryRecord("START", "ADMIN", s3);
    insertHistoryRecord("PAUSE", "ADMIN", p1a);
    insertHistoryRecord("RESUME", "ADMIN", r1a);
    insertHistoryRecord("PAUSE", "ADMIN", p2a);
    insertHistoryRecord("RESUME", "ADMIN", r2a);

    // Active: (c3 - s3) = 480s
    // Paused: (r1a - p1a) + (r2a - p2a) = 60s + 120s = 180s
    // Duration: 480 - 180 = 300s

    const dur3 = calculatePauseAwareDuration(EVENT_ID, s3, c3);
    assert(dur3 === 300, `Duration with multiple pauses: expected 300s, got ${dur3}s`);

    resetDb();

    // ========================================================================
    // GROUP 4: Participant starting after an earlier pause
    // ========================================================================
    console.log("\n--- GROUP 4: Participant starting after an earlier pause ---");

    const s4 = iso(300000); // attempt starts AFTER pause ended (+5 min)
    const p4a = iso(60000); // pause before attempt started (+1 min)
    const r4a = iso(180000); // resume before attempt started (+3 min)
    const c4 = iso(420000); // complete (+7 min)

    // Active: c4 - s4 = 120s
    // Paused: 0 (pause was before attempt started)
    // Duration: 120s

    const dur4 = calculatePauseAwareDuration(EVENT_ID, s4, c4);
    assert(dur4 === 120, `Duration when starting after pause: expected 120s, got ${dur4}s`);

    resetDb();

    // ========================================================================
    // GROUP 5: First finisher does not end event
    // ========================================================================
    console.log("\n--- GROUP 5: First finisher does not end event ---");

    const p5a = registerParticipant("p6eps", "Phase6 Epsilon A");
    const p5b = registerParticipant("p6epsb", "Phase6 Epsilon B");

    db.prepare(`UPDATE events SET status = 'ACTIVE', started_at = ? WHERE id = ?`).run(iso(0), EVENT_ID);
    insertHistoryRecord("START", "ADMIN", iso(0));

    // Participant A completes all 8 levels
    const r5a = await fetchRaw("/api/participant/join", { method: "POST", body: JSON.stringify({ accessId: "p6eps" }) });
    const cookie5a = extractCookie(r5a.setCookie);
    const r5aComplete = await completeAllLevels(cookie5a);
    assert(r5aComplete.status === 200, "Participant A completes all levels");
    assert(r5aComplete.body.eventEnded === false, "Event NOT ended after first finisher");

    // Verify event still ACTIVE
    const ev5 = db.prepare(`SELECT status FROM events WHERE id = ?`).get(EVENT_ID);
    assert(ev5.status === "ACTIVE", "Event status still ACTIVE after first finisher");

    resetDb();

    // ========================================================================
    // GROUP 6: Last finisher automatically ends event
    // ========================================================================
    console.log("\n--- GROUP 6: Last finisher automatically ends event ---");

    const p6a = registerParticipant("p6zeta", "Phase6 Zeta A");
    const p6b = registerParticipant("p6zetab", "Phase6 Zeta B");

    db.prepare(`UPDATE events SET status = 'ACTIVE', started_at = ? WHERE id = ?`).run(iso(0), EVENT_ID);
    insertHistoryRecord("START", "ADMIN", iso(0));

    // Participant A completes
    const r6a = await fetchRaw("/api/participant/join", { method: "POST", body: JSON.stringify({ accessId: "p6zeta" }) });
    const cookie6a = extractCookie(r6a.setCookie);
    const r6aComplete = await completeAllLevels(cookie6a);
    assert(r6aComplete.status === 200, "Participant A completes all levels");
    assert(r6aComplete.body.eventEnded === false, "Event NOT ended after first finisher (2 registered)");

    // Participant B completes → should auto-end
    const r6b = await fetchRaw("/api/participant/join", { method: "POST", body: JSON.stringify({ accessId: "p6zetab" }) });
    const cookie6b = extractCookie(r6b.setCookie);
    const r6bComplete = await completeAllLevels(cookie6b);
    assert(r6bComplete.status === 200, "Participant B completes all levels");
    assert(r6bComplete.body.eventEnded === true, "Event auto-ended after last finisher");

    // Verify event is ENDED
    const ev6 = db.prepare(`SELECT status FROM events WHERE id = ?`).get(EVENT_ID);
    assert(ev6.status === "ENDED", "Event status = ENDED after last finisher");

    // Verify END recorded with actor_type = SYSTEM
    const endHistory = db.prepare(`
        SELECT action, actor_type FROM event_state_history
        WHERE event_id = ? AND action = 'END'
        ORDER BY id DESC LIMIT 1
    `).get(EVENT_ID);
    assert(endHistory.action === "END", "END action recorded");
    assert(endHistory.actor_type === "SYSTEM", "actor_type = SYSTEM for automatic ending");

    resetDb();

    // ========================================================================
    // GROUP 7: Manual organiser ending with unfinished participants
    // ========================================================================
    console.log("\n--- GROUP 7: Manual organiser ending with unfinished participants ---");

    const p7a = registerParticipant("p6eta", "Phase6 Eta A");
    const p7b = registerParticipant("p6etab", "Phase6 Eta B");

    db.prepare(`UPDATE events SET status = 'ACTIVE', started_at = ? WHERE id = ?`).run(iso(0), EVENT_ID);
    insertHistoryRecord("START", "ADMIN", iso(0));

    // Participant A completes (but B doesn't)
    const r7a = await fetchRaw("/api/participant/join", { method: "POST", body: JSON.stringify({ accessId: "p6eta" }) });
    const cookie7a = extractCookie(r7a.setCookie);
    const r7aComplete = await completeAllLevels(cookie7a);
    assert(r7aComplete.body.eventEnded === false, "Event NOT ended after A completes (B unfinished)");

    // Organiser manually ends via admin API
    const r7end = await fetchRaw("/api/admin/event/end", { method: "POST", headers: { Cookie: `tls_admin_session=${adminToken}` } });
    assert(r7end.status === 200, "Manual end returns 200");
    assert(r7end.body.success === true, "Manual end success=true");

    // Verify event is ENDED
    const ev7 = db.prepare(`SELECT status FROM events WHERE id = ?`).get(EVENT_ID);
    assert(ev7.status === "ENDED", "Event status = ENDED after manual end");

    // Verify END recorded with actor_type = ADMIN
    const endHistory7 = db.prepare(`
        SELECT action, actor_type FROM event_state_history
        WHERE event_id = ? AND action = 'END' AND actor_type = 'ADMIN'
        ORDER BY id DESC LIMIT 1
    `).get(EVENT_ID);
    assert(endHistory7.action === "END", "Manual END recorded with actor_type = ADMIN");

    resetDb();

    // ========================================================================
    // GROUP 8: No answers accepted after ENDED
    // ========================================================================
    console.log("\n--- GROUP 8: No answers accepted after ENDED ---");

    const p8 = registerParticipant("p6theta", "Phase6 Theta");

    db.prepare(`UPDATE events SET status = 'ACTIVE', started_at = ? WHERE id = ?`).run(iso(0), EVENT_ID);
    insertHistoryRecord("START", "ADMIN", iso(0));

    const r8 = await fetchRaw("/api/participant/join", { method: "POST", body: JSON.stringify({ accessId: "p6theta" }) });
    const cookie8 = extractCookie(r8.setCookie);

    // End event manually
    await fetchRaw("/api/admin/event/end", { method: "POST", headers: { Cookie: `tls_admin_session=${adminToken}` } });

    // Try to submit answer
    const r8ans = await fetchWithCookie("/api/participant/answer", { method: "POST", body: JSON.stringify({ answer: "HELP" }) }, cookie8);
    assert(r8ans.status === 400, "Answer after ENDED returns 400");

    resetDb();

    // ========================================================================
    // GROUP 9: IN_PROGRESS attempt has NULL duration
    // ========================================================================
    console.log("\n--- GROUP 9: IN_PROGRESS attempt has NULL duration ---");

    const p9 = registerParticipant("p6iota", "Phase6 Iota");

    db.prepare(`UPDATE events SET status = 'ACTIVE', started_at = ? WHERE id = ?`).run(iso(0), EVENT_ID);
    insertHistoryRecord("START", "ADMIN", iso(0));

    const r9 = await fetchRaw("/api/participant/join", { method: "POST", body: JSON.stringify({ accessId: "p6iota" }) });
    const cookie9 = extractCookie(r9.setCookie);

    // Complete first level only (not final)
    const r9a = await fetchWithCookie("/api/participant/answer", { method: "POST", body: JSON.stringify({ answer: "HELP" }) }, cookie9);
    assert(r9a.status === 200, "First level correct");

    // Verify attempt is IN_PROGRESS with NULL duration
    const att9 = db.prepare(`SELECT status, duration_seconds, completed_at FROM attempts WHERE event_participant_id = ?`).get(p9.epId);
    assert(att9.status === "IN_PROGRESS", "Attempt still IN_PROGRESS after first level");
    assert(att9.completed_at === null, "completed_at is NULL for IN_PROGRESS");
    assert(att9.duration_seconds === null, "duration_seconds is NULL for IN_PROGRESS");

    resetDb();

    // ========================================================================
    // GROUP 10: Leaderboard with NULL durations excluded
    // ========================================================================
    console.log("\n--- GROUP 10: Leaderboard NULL duration exclusion ---");

    const p10a = registerParticipant("p6kap", "Phase6 Kappa A");
    const p10b = registerParticipant("p6kapb", "Phase6 Kappa B");

    db.prepare(`UPDATE events SET status = 'ACTIVE', started_at = ? WHERE id = ?`).run(iso(0), EVENT_ID);
    insertHistoryRecord("START", "ADMIN", iso(0));

    // p10a completes with valid duration
    const r10a = await fetchRaw("/api/participant/join", { method: "POST", body: JSON.stringify({ accessId: "p6kap" }) });
    const cookie10a = extractCookie(r10a.setCookie);
    const r10aComplete = await completeAllLevels(cookie10a);
    assert(r10aComplete.body.duration_seconds !== null, "Participant A has duration_seconds");

    // p10b completes but with NULL duration (simulate by directly updating DB)
    const r10b = await fetchRaw("/api/participant/join", { method: "POST", body: JSON.stringify({ accessId: "p6kapb" }) });
    const cookie10b = extractCookie(r10b.setCookie);
    const r10bComplete = await completeAllLevels(cookie10b);
    const att10b = db.prepare(`SELECT id FROM attempts WHERE event_participant_id = ?`).get(p10b.epId);
    db.prepare(`UPDATE attempts SET duration_seconds = NULL WHERE id = ?`).run(att10b.id);

    // Leaderboard should only include p10a
    const lb10 = await fetchAdmin("/api/admin/leaderboard", {}, adminToken);
    assert(lb10.status === 200, "Leaderboard returns 200");
    assert(lb10.body.leaderboard.length === 1, "Leaderboard excludes NULL duration (1 entry)");
    assert(lb10.body.leaderboard[0].fullName === "Phase6 Kappa A", "Only valid duration ranked");

    resetDb();

    // Clean up admin session
    deleteAdminSession(adminSession.sessionToken);

    console.log(`\n=== RESULTS: ${passed} passed, ${failed} failed ===`);
    if (failed > 0) process.exitCode = 1;
    db.close();
}

run().catch(error => {
    console.error("Test error:", error);
    process.exitCode = 1;
    db.close();
});
