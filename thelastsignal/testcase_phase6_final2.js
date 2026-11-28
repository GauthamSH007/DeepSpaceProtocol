const { randomUUID } = require("crypto");
const db = require("./database/db");
const { createAdminSession, deleteAdminSession } = require("./services/admin-auth");
const { calculatePauseAwareDuration } = require("./services/duration-calculation");

const EVENT_ID = "last-signal";
const BASE_URL = process.env.TEST_BASE_URL || "http://localhost:3000";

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
    const response = await fetch(`${BASE_URL}${path}`, { ...options, headers });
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
    const response = await fetch(`${BASE_URL}${path}`, { ...options, headers });
    const text = await response.text();
    let body = null;
    try { body = JSON.parse(text); } catch (e) { body = text; }
    return { status: response.status, body };
}

async function fetchAdmin(path, options = {}, token = null) {
    const headers = { "Content-Type": "application/json", ...options.headers };
    if (token) headers.Cookie = `tls_admin_session=${token}`;
    const response = await fetch(`${BASE_URL}${path}`, { ...options, headers });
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

const BASE = Date.now();
function iso(msOffset) {
    return new Date(BASE + msOffset).toISOString();
}

async function completeAllLevels(cookie) {
    const answers = ["HELP", "A", "S4", "6KHZ", "500OHM", "3000MV", "1.592KOHM", "723HZ"];
    for (const ans of answers) {
        const r = await fetchWithCookie("/api/participant/answer", { method: "POST", body: JSON.stringify({ answer: ans }) }, cookie);
        if (r.status !== 200 || !r.body.correct) throw new Error(`Answer "${ans}" failed: ${JSON.stringify(r.body)}`);
    }
}

function resetDb() {
    db.prepare("DELETE FROM submissions").run();
    db.prepare("DELETE FROM attempts").run();
    db.prepare("DELETE FROM event_participants WHERE event_id = ?").run(EVENT_ID);
    db.prepare("DELETE FROM participants WHERE full_name LIKE ?").run("Phase6%");
    db.prepare("DELETE FROM participants WHERE full_name IN (?, ?, ?, ?)").run("Test Alpha", "Concurrent A", "Concurrent B", "Rollback Test");
    db.prepare("DELETE FROM participants WHERE full_name LIKE ?").run("Post%");
    db.prepare("DELETE FROM participants WHERE full_name LIKE ?").run("History%");
    db.prepare("DELETE FROM event_state_history WHERE event_id = ?").run(EVENT_ID);
    db.prepare(`UPDATE events SET status = 'DRAFT', started_at = NULL, paused_at = NULL, ended_at = NULL WHERE id = ?`).run(EVENT_ID);
    db.prepare("DELETE FROM admin_sessions").run();
}

async function run() {
    console.log("\n=== PHASE 6 — ATOMIC AUTOMATIC COMPLETION REVIEW ===\n");

    resetDb();

    const adminSession = createAdminSession();
    const adminToken = adminSession.sessionToken;

    // ========================================================================
    // REQUIREMENT 1: Concurrent final submissions
    // ========================================================================
    console.log("\n--- REQUIREMENT 1: Concurrent final submissions ---");

    const pA = registerParticipant("conca", "Concurrent A");
    const pB = registerParticipant("concb", "Concurrent B");

    db.prepare(`UPDATE events SET status = 'ACTIVE', started_at = ? WHERE id = ?`).run(iso(0), EVENT_ID);
    insertHistoryRecord("START", "ADMIN", iso(0));

    // Both participants join
    const joinA = await fetchRaw("/api/participant/join", { method: "POST", body: JSON.stringify({ accessId: "conca" }) });
    const cookieA = extractCookie(joinA.setCookie);
    const joinB = await fetchRaw("/api/participant/join", { method: "POST", body: JSON.stringify({ accessId: "concb" }) });
    const cookieB = extractCookie(joinB.setCookie);
    assert(joinA.status === 200, "Participant A joins");
    assert(joinB.status === 200, "Participant B joins");

    // Both advance to level 7
    const answers1to7 = ["HELP", "A", "S4", "6KHZ", "500OHM", "3000MV", "1.592KOHM"];
    for (const ans of answers1to7) {
        await fetchWithCookie("/api/participant/answer", { method: "POST", body: JSON.stringify({ answer: ans }) }, cookieA);
        await fetchWithCookie("/api/participant/answer", { method: "POST", body: JSON.stringify({ answer: ans }) }, cookieB);
    }

    // Submit final answers CONCURRENTLY
    // The active-duration contract is integer seconds; ensure this integration
    // fixture spans at least one whole second instead of relying on the former
    // timezone parsing bug to manufacture a positive result.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const finalA = fetchWithCookie("/api/participant/answer", { method: "POST", body: JSON.stringify({ answer: "723HZ" }) }, cookieA);
    const finalB = fetchWithCookie("/api/participant/answer", { method: "POST", body: JSON.stringify({ answer: "723HZ" }) }, cookieB);
    const [resA, resB] = await Promise.all([finalA, finalB]);

    // Both should complete successfully
    assert(resA.status === 200, "Concurrent A final answer returns 200");
    assert(resB.status === 200, "Concurrent B final answer returns 200");
    assert(resA.body.completed === true, "Concurrent A completed = true");
    assert(resB.body.completed === true, "Concurrent B completed = true");
    assert(resA.body.durationSeconds !== null, "Concurrent A has durationSeconds");
    assert(resB.body.durationSeconds !== null, "Concurrent B has durationSeconds");
    assert(resA.body.durationSeconds > 0, "Concurrent A duration > 0");
    assert(resB.body.durationSeconds > 0, "Concurrent B duration > 0");

    // Event should be ENDED exactly once
    const ev = db.prepare(`SELECT status FROM events WHERE id = ?`).get(EVENT_ID);
    assert(ev.status === "ENDED", "Event status = ENDED after concurrent completions");

    const endRecords = db.prepare(`
        SELECT id, action, actor_type FROM event_state_history
        WHERE event_id = ? AND action = 'END'
    `).all(EVENT_ID);
    assert(endRecords.length === 1, "Exactly one END record in event_state_history");
    assert(endRecords[0].actor_type === "SYSTEM", "END record actor_type = SYSTEM");

    // Both attempts should have COMPLETED status and duration
    const attA = db.prepare(`SELECT status, duration_seconds FROM attempts WHERE event_participant_id = ?`).get(pA.epId);
    const attB = db.prepare(`SELECT status, duration_seconds FROM attempts WHERE event_participant_id = ?`).get(pB.epId);
    assert(attA.status === "COMPLETED", "Attempt A status = COMPLETED");
    assert(attB.status === "COMPLETED", "Attempt B status = COMPLETED");
    assert(attA.duration_seconds !== null, "Attempt A duration_seconds stored");
    assert(attB.duration_seconds !== null, "Attempt B duration_seconds stored");

    resetDb();

    // A repeated final request must not create another Level 08 submission.
    // Keep a second registration unfinished so the event remains ACTIVE and
    // the repeated request reaches participant-session validation normally.
    const duplicateParticipant = registerParticipant("dupfinal", "Phase6 Duplicate Final");
    registerParticipant("dupfinalblocker", "Phase6 Duplicate Blocker");
    db.prepare(`UPDATE events SET status = 'ACTIVE', started_at = ? WHERE id = ?`).run(iso(0), EVENT_ID);
    insertHistoryRecord("START", "ADMIN", iso(0));

    const duplicateJoin = await fetchRaw("/api/participant/join", {
        method: "POST",
        body: JSON.stringify({ accessId: "dupfinal" })
    });
    const duplicateCookie = extractCookie(duplicateJoin.setCookie);
    assert(duplicateJoin.status === 200, "Duplicate-final participant joins");

    await completeAllLevels(duplicateCookie);

    const duplicateAttempt = db.prepare(`
        SELECT id FROM attempts WHERE event_participant_id = ?
    `).get(duplicateParticipant.epId);
    const firstFinalSubmissionCount = db.prepare(`
        SELECT count(*) AS n
        FROM submissions
        WHERE attempt_id = ? AND normalized_answer = '723HZ'
    `).get(duplicateAttempt.id).n;
    assert(firstFinalSubmissionCount === 1, "Initial final submission is recorded once");

    const duplicateFinal = await fetchWithCookie(
        "/api/participant/answer",
        { method: "POST", body: JSON.stringify({ answer: "723HZ" }) },
        duplicateCookie
    );
    assert(duplicateFinal.status === 400, "Duplicate final request is rejected");

    const finalSubmissionCountAfterRetry = db.prepare(`
        SELECT count(*) AS n
        FROM submissions
        WHERE attempt_id = ? AND normalized_answer = '723HZ'
    `).get(duplicateAttempt.id).n;
    assert(finalSubmissionCountAfterRetry === 1, "Duplicate final request creates no second submission");

    resetDb();

    // ========================================================================
    // REQUIREMENT 2: Transaction rollback on deliberate failure
    // ========================================================================
    console.log("\n--- REQUIREMENT 2: Transaction rollback on deliberate failure ---");

    // Test that db.transaction rolls back on error by directly testing the
    // transaction mechanism with a deliberate failure.
    const rollbackParticipant = registerParticipant("rollback", "Rollback Test");
    db.prepare(`UPDATE events SET status = 'ACTIVE', started_at = ? WHERE id = ?`).run(iso(0), EVENT_ID);
    insertHistoryRecord("START", "ADMIN", iso(0));

    const rollbackJoin = await fetchRaw("/api/participant/join", {
        method: "POST",
        body: JSON.stringify({ accessId: "rollback" })
    });
    const rollbackCookie = extractCookie(rollbackJoin.setCookie);
    assert(rollbackJoin.status === 200, "Rollback participant joins");

    for (const answer of ["HELP", "A", "S4", "6KHZ", "500OHM", "3000MV", "1.592KOHM"]) {
        const response = await fetchWithCookie(
            "/api/participant/answer",
            { method: "POST", body: JSON.stringify({ answer }) },
            rollbackCookie
        );
        if (response.status !== 200 || !response.body.correct) {
            throw new Error(`Setup answer failed: ${JSON.stringify(response.body)}`);
        }
    }

    const rollbackAttempt = db.prepare(`
        SELECT id, status, current_level, duration_seconds
        FROM attempts
        WHERE event_participant_id = ?
    `).get(rollbackParticipant.epId);
    assert(rollbackAttempt.current_level === 7, "Rollback participant reaches final level");

    // Abort the completion UPDATE after the route has inserted the final
    // submission. The transaction must roll that INSERT back as well.
    db.exec(`
        CREATE TRIGGER phase6_abort_final_completion
        BEFORE UPDATE OF status ON attempts
        WHEN NEW.id = '${rollbackAttempt.id}' AND NEW.status = 'COMPLETED'
        BEGIN
            SELECT RAISE(ABORT, 'phase6 deliberate completion failure');
        END;
    `);

    const failedFinal = await fetchWithCookie(
        "/api/participant/answer",
        { method: "POST", body: JSON.stringify({ answer: "723HZ" }) },
        rollbackCookie
    );
    db.exec("DROP TRIGGER phase6_abort_final_completion");

    assert(failedFinal.status === 500, "Final completion failure returns 500");

    const rollbackState = db.prepare(`
        SELECT status, current_level, completed_at, duration_seconds
        FROM attempts
        WHERE id = ?
    `).get(rollbackAttempt.id);
    assert(rollbackState.status === "IN_PROGRESS", "Failed final completion leaves attempt in progress");
    assert(rollbackState.current_level === 7, "Failed final completion does not advance level");
    assert(rollbackState.completed_at === null && rollbackState.duration_seconds === null, "Failed final completion stores no completion data");

    const finalSubmissionCount = db.prepare(`
        SELECT count(*) AS n
        FROM submissions
        WHERE attempt_id = ? AND normalized_answer = '723HZ'
    `).get(rollbackAttempt.id).n;
    assert(finalSubmissionCount === 0, "Final submission is rolled back with completion transaction");

    resetDb();

    const throwInsideTransaction = true;
    let transactionRolledBack = false;

    try {
        db.transaction(() => {
            // Record a submission (simulating part of completion)
            const subId = randomUUID();
            const attemptId = randomUUID();
            db.prepare(`
                INSERT INTO submissions (id, attempt_id, question_id, submitted_answer, normalized_answer, is_correct, idempotency_key, submitted_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
            `).run(subId, attemptId, "nonexistent-question", "test", "test", 1, randomUUID());

            // Mark attempt completed
            db.prepare("UPDATE attempts SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP WHERE id = ?").run(attemptId);

            // Calculate and store duration
            db.prepare("UPDATE attempts SET duration_seconds = 300 WHERE id = ?").run(attemptId);

            // Deliberate failure after recording completion data
            throw new Error("DELIBERATE TEST FAILURE");
        })();
    } catch (e) {
        // Expected — transaction should roll back
        transactionRolledBack = true;
    }

    assert(transactionRolledBack, "Transaction threw on deliberate failure");

    // Verify NOTHING was persisted (full rollback)
    const subCount = db.prepare(`SELECT count(*) AS n FROM submissions`).get().n;
    assert(subCount === 0, "No submissions persisted after rollback");

    const attemptCount = db.prepare(`SELECT count(*) AS n FROM attempts`).get().n;
    assert(attemptCount === 0, "No attempts persisted after rollback");

    resetDb();

    // ========================================================================
    // REQUIREMENT 3: Post-completion requests rejected
    // ========================================================================
    console.log("\n--- REQUIREMENT 3: Post-completion requests rejected ---");

    resetDb();

    const pP = registerParticipant("postend", "Post End Test");
    const adminSession3 = createAdminSession();
    const adminToken3 = adminSession3.sessionToken;

    db.prepare(`UPDATE events SET status = 'ACTIVE', started_at = ? WHERE id = ?`).run(iso(0), EVENT_ID);
    insertHistoryRecord("START", "ADMIN", iso(0));

    const joinP = await fetchRaw("/api/participant/join", { method: "POST", body: JSON.stringify({ accessId: "postend" }) });
    const cookieP = extractCookie(joinP.setCookie);

    // Manually end the event via admin API
    await fetchAdmin("/api/admin/event/end", { method: "POST" }, adminToken3);

    const evPost = db.prepare(`SELECT status FROM events WHERE id = ?`).get(EVENT_ID);
    assert(evPost.status === "ENDED", "Event is ENDED");

    // Try to submit answer — should be 400, not 500
    const resPost = await fetchWithCookie("/api/participant/answer", { method: "POST", body: JSON.stringify({ answer: "HELP" }) }, cookieP);
    assert(resPost.status === 400, "Answer after ENDED returns 400 (not 500)");
    assert(resPost.body.error && resPost.body.error.includes("not accepted"), "Error message explains why");

    // Try to join — should be 400
    const joinPost = await fetchRaw("/api/participant/join", { method: "POST", body: JSON.stringify({ accessId: "postend2" }) });
    assert(joinPost.status === 400, "Join after ENDED returns 400");

    deleteAdminSession(adminSession3);
    resetDb();

    // ========================================================================
    // REQUIREMENT 4: Duration accuracy
    // ========================================================================
    console.log("\n--- REQUIREMENT 4: Duration accuracy ---");

    // 4a: Single ACTIVE interval
    const sA = iso(0);
    const cA = iso(300000); // 5 minutes later
    const durA = calculatePauseAwareDuration(EVENT_ID, sA, cA);
    assert(durA === 300, `Single interval: expected 300s, got ${durA}s`);

    // 4b: Multiple pause/resume intervals
    db.prepare(`UPDATE events SET status = 'ACTIVE', started_at = ? WHERE id = ?`).run(iso(0), EVENT_ID);
    insertHistoryRecord("START", "ADMIN", iso(0));
    insertHistoryRecord("PAUSE", "ADMIN", iso(60000));
    insertHistoryRecord("RESUME", "ADMIN", iso(120000));
    insertHistoryRecord("PAUSE", "ADMIN", iso(240000));
    insertHistoryRecord("RESUME", "ADMIN", iso(360000));
    // Attempt: s=0, c=480000
    // Paused: (120000-60000) + (360000-240000) = 60000 + 120000 = 180s
    // Active: 480000 - 180000 = 300s
    const durB = calculatePauseAwareDuration(EVENT_ID, iso(0), iso(480000));
    assert(durB === 300, `Multiple pauses: expected 300s, got ${durB}s`);

    // 4c: Participant starting after an earlier pause
    // Pause: 60000-120000 (completely before attempt)
    // Attempt starts at 300000, completes at 420000
    // Active: 420000 - 300000 = 120s (no pause during attempt window)
    insertHistoryRecord("START", "ADMIN", iso(300000));
    insertHistoryRecord("PAUSE", "ADMIN", iso(60000));
    insertHistoryRecord("RESUME", "ADMIN", iso(120000));
    const durC = calculatePauseAwareDuration(EVENT_ID, iso(300000), iso(420000));
    assert(durC === 120, `Start after pause: expected 120s, got ${durC}s`);

    resetDb();

    // ========================================================================
    // REQUIREMENT 5: Event history
    // ========================================================================
    console.log("\n--- REQUIREMENT 5: Event history ---");

    const pH = registerParticipant("hist", "History Test");
    db.prepare(`UPDATE events SET status = 'ACTIVE', started_at = ? WHERE id = ?`).run(iso(0), EVENT_ID);
    insertHistoryRecord("START", "ADMIN", iso(0));
    insertHistoryRecord("PAUSE", "ADMIN", iso(60000));
    insertHistoryRecord("RESUME", "ADMIN", iso(120000));

    const joinH = await fetchRaw("/api/participant/join", { method: "POST", body: JSON.stringify({ accessId: "hist" }) });
    const cookieH = extractCookie(joinH.setCookie);
    await completeAllLevels(cookieH);

    // Verify all history records
    const allHist = db.prepare(`
        SELECT action, actor_type, created_at
        FROM event_state_history
        WHERE event_id = ?
        ORDER BY id
    `).all(EVENT_ID);

    const actions = allHist.map(h => h.action);
    const actors = allHist.map(h => h.actor_type);

    assert(actions.includes("START"), "START in history");
    assert(actions.includes("PAUSE"), "PAUSE in history");
    assert(actions.includes("RESUME"), "RESUME in history");
    assert(actions.includes("END"), "END in history");

    const startRec = allHist.find(h => h.action === "START");
    assert(startRec.actor_type === "ADMIN", "START actor_type = ADMIN");

    const pauseRec = allHist.find(h => h.action === "PAUSE");
    assert(pauseRec.actor_type === "ADMIN", "PAUSE actor_type = ADMIN");

    const resumeRec = allHist.find(h => h.action === "RESUME");
    assert(resumeRec.actor_type === "ADMIN", "RESUME actor_type = ADMIN");

    const endRec = allHist.find(h => h.action === "END");
    assert(endRec.actor_type === "SYSTEM", "END actor_type = SYSTEM (automatic)");

    assert(allHist.every(h => h.created_at !== null), "All records have created_at");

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
