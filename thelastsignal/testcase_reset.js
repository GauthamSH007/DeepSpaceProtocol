const { randomUUID } = require("crypto");
const db = require("./database/db");
const {
    createAdminSession,
    deleteAdminSession
} = require("./services/admin-auth");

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
    const response = await fetch(`${BASE_URL}${path}`, {
        ...options,
        headers
    });
    let body = null;
    try {
        body = await response.json();
    } catch (e) {
        body = await response.text();
    }
    return { status: response.status, body };
}

async function fetchWithCookie(path, options = {}, token) {
    const headers = { "Content-Type": "application/json", ...options.headers };
    if (token) headers.Cookie = `tls_admin_session=${token}`;
    const response = await fetch(`${BASE_URL}${path}`, {
        ...options,
        headers
    });
    let body = null;
    try {
        body = await response.json();
    } catch (e) {
        body = await response.text();
    }
    return { status: response.status, body };
}

// ---- Test data setup ----

function insertTestData() {
    const participantId1 = randomUUID();
    const participantId2 = randomUUID();
    const epId1 = randomUUID();
    const epId2 = randomUUID();
    const attemptId1 = randomUUID();
    const attemptId2 = randomUUID();
    const submissionId1 = randomUUID();
    const submissionId2 = randomUUID();

    db.prepare(`INSERT INTO participants (id, full_name, created_at) VALUES (?, ?, CURRENT_TIMESTAMP)`)
        .run(participantId1, "Test Alpha");
    db.prepare(`INSERT INTO participants (id, full_name, created_at) VALUES (?, ?, CURRENT_TIMESTAMP)`)
        .run(participantId2, "Test Beta");

    db.prepare(`INSERT INTO event_participants (id, event_id, participant_id, access_id, registered_at) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)`)
        .run(epId1, EVENT_ID, participantId1, "testalpha");
    db.prepare(`INSERT INTO event_participants (id, event_id, participant_id, access_id, registered_at) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)`)
        .run(epId2, EVENT_ID, participantId2, "testbeta");

    db.prepare(`INSERT INTO attempts (id, event_participant_id, current_level, status, started_at, created_at) VALUES (?, ?, 0, 'IN_PROGRESS', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`)
        .run(attemptId1, epId1);
    db.prepare(`INSERT INTO attempts (id, event_participant_id, current_level, status, started_at, completed_at, duration_seconds, created_at) VALUES (?, ?, 3, 'COMPLETED', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 3600, CURRENT_TIMESTAMP)`)
        .run(attemptId2, epId2);

    db.prepare(`INSERT INTO submissions (id, attempt_id, question_id, submitted_answer, normalized_answer, is_correct, idempotency_key, submitted_at) VALUES (?, ?, (SELECT id FROM questions WHERE slug = 'unknown-transmission'), 'HELP', 'HELP', 1, 'key1', CURRENT_TIMESTAMP)`)
        .run(submissionId1, attemptId1);
    db.prepare(`INSERT INTO submissions (id, attempt_id, question_id, submitted_answer, normalized_answer, is_correct, idempotency_key, submitted_at) VALUES (?, ?, (SELECT id FROM questions WHERE slug = 'locked-circuit'), 'A', 'A', 1, 'key2', CURRENT_TIMESTAMP)`)
        .run(submissionId2, attemptId2);

    return { epId1, epId2, attemptId1, attemptId2 };
}

// ---- Tests ----

async function run() {
    console.log("\n=== PARTICIPANT RESET TESTS ===\n");

    // Create admin session for authenticated tests
    const session = createAdminSession();
    const token = session.sessionToken;
    console.log("Admin session created for testing.");

    // Insert test data
    insertTestData();

    // Verify test data was inserted
    const epCountBefore = db.prepare(`SELECT count(*) AS n FROM event_participants WHERE event_id = ?`).get(EVENT_ID).n;
    const attemptsCountBefore = db.prepare(`SELECT count(*) AS n FROM attempts`).get().n;
    const submissionsCountBefore = db.prepare(`SELECT count(*) AS n FROM submissions`).get().n;
    const participantsCountBefore = db.prepare(`SELECT count(*) AS n FROM participants`).get().n;
    const eqCountBefore = db.prepare(`SELECT count(*) AS n FROM event_questions WHERE event_id = ?`).get(EVENT_ID).n;

    console.log(`\nTest data: ${epCountBefore} event_participants, ${attemptsCountBefore} attempts, ${submissionsCountBefore} submissions, ${participantsCountBefore} participants, ${eqCountBefore} event_questions`);

    // TEST 1: Unauthenticated access rejected (no cookie at all)
    console.log("\n--- TEST 1: Unauthenticated access ---");
    const unauthResponse = await fetchRaw("/api/admin/participants/reset", { method: "POST" });
    assert(unauthResponse.status === 401, "Unauthenticated reset returns 401");

    // TEST 2: Unauthenticated GET participants rejected
    console.log("\n--- TEST 2: Unauthenticated GET participants ---");
    const unauthParticipants = await fetchRaw("/api/admin/participants");
    assert(unauthParticipants.status === 401, "Unauthenticated GET participants returns 401");

    // TEST 3: Successful reset (event is DRAFT)
    console.log("\n--- TEST 3: Successful reset (DRAFT) ---");
    const resetResponse = await fetchWithCookie("/api/admin/participants/reset", { method: "POST" }, token);
    assert(resetResponse.status === 200, "Authenticated reset returns 200");
    assert(resetResponse.body.success === true, "Reset response has success=true");
    assert(resetResponse.body.removedCount === 2, "Reset removed 2 participant registrations");

    // Verify deletions
    const epCountAfter = db.prepare(`SELECT count(*) AS n FROM event_participants WHERE event_id = ?`).get(EVENT_ID).n;
    const attemptsCountAfter = db.prepare(`SELECT count(*) AS n FROM attempts`).get().n;
    const submissionsCountAfter = db.prepare(`SELECT count(*) AS n FROM submissions`).get().n;
    const participantsCountAfter = db.prepare(`SELECT count(*) AS n FROM participants`).get().n;

    assert(epCountAfter === 0, "All event_participants for event deleted");
    assert(attemptsCountAfter === 0, "All attempts deleted");
    assert(submissionsCountAfter === 0, "All submissions deleted");
    assert(participantsCountAfter === 0, "Orphaned participants deleted");

    // TEST 4: Eight challenge associations remain intact
    console.log("\n--- TEST 4: Eight challenge associations preserved ---");
    const eqCountAfter = db.prepare(`SELECT count(*) AS n FROM event_questions WHERE event_id = ?`).get(EVENT_ID).n;
    assert(eqCountAfter === 8, "Eight event_questions remain after reset");
    assert(eqCountAfter === eqCountBefore, "event_questions count unchanged");

    // Verify event still exists
    const event = db.prepare(`SELECT id, status FROM events WHERE id = ?`).get(EVENT_ID);
    assert(event !== undefined, "Event record preserved");
    assert(event.status === "DRAFT", "Event status still DRAFT");

    // TEST 5: Reset rejection when event is not DRAFT
    console.log("\n--- TEST 5: Rejection when not DRAFT ---");
    db.prepare(`UPDATE events SET status = 'ACTIVE' WHERE id = ?`).run(EVENT_ID);
    const activeResetResponse = await fetchWithCookie("/api/admin/participants/reset", { method: "POST" }, token);
    assert(activeResetResponse.status === 400, "Reset rejected when ACTIVE (400)");
    assert(activeResetResponse.body.error && activeResetResponse.body.error.includes("DRAFT"), "Error message mentions DRAFT");

    db.prepare(`UPDATE events SET status = 'PAUSED' WHERE id = ?`).run(EVENT_ID);
    const pausedResetResponse = await fetchWithCookie("/api/admin/participants/reset", { method: "POST" }, token);
    assert(pausedResetResponse.status === 400, "Reset rejected when PAUSED (400)");

    db.prepare(`UPDATE events SET status = 'ENDED' WHERE id = ?`).run(EVENT_ID);
    const endedResetResponse = await fetchWithCookie("/api/admin/participants/reset", { method: "POST" }, token);
    assert(endedResetResponse.status === 400, "Reset rejected when ENDED (400)");

    // Restore DRAFT
    db.prepare(`UPDATE events SET status = 'DRAFT' WHERE id = ?`).run(EVENT_ID);

    // TEST 6: GET /api/admin/participants endpoint
    console.log("\n--- TEST 6: GET /api/admin/participants ---");
    const participantsResponse = await fetchWithCookie("/api/admin/participants", {}, token);
    assert(participantsResponse.status === 200, "GET participants returns 200");
    assert(participantsResponse.body.count === 0, "Participant count is 0 after reset");

    // TEST 7: Database consistency after all tests
    console.log("\n--- TEST 7: Database consistency after all tests ---");
    const finalEqCount = db.prepare(`SELECT count(*) AS n FROM event_questions WHERE event_id = ?`).get(EVENT_ID).n;
    const finalEventStatus = db.prepare(`SELECT status FROM events WHERE id = ?`).get(EVENT_ID).status;
    assert(finalEqCount === 8, "event_questions still has 8 rows after all tests");
    assert(finalEventStatus === "DRAFT", "Event restored to DRAFT after tests");

    // TEST 8: Transaction rollback on deliberate failure
    console.log("\n--- TEST 8: Transaction rollback on deliberate failure ---");
    const rollbackData = insertTestData();

    const beforeEP = db.prepare(`SELECT count(*) AS n FROM event_participants WHERE event_id = ?`).get(EVENT_ID).n;
    const beforeAttempts = db.prepare(`SELECT count(*) AS n FROM attempts`).get().n;
    const beforeSubmissions = db.prepare(`SELECT count(*) AS n FROM submissions`).get().n;
    const beforeParticipants = db.prepare(`SELECT count(*) AS n FROM participants`).get().n;

    // Run a transaction that mimics the reset deletion order but throws midway
    const failingTransaction = db.transaction(() => {
        // Step 1: Delete submissions (like reset does)
        db.prepare(`
            DELETE FROM submissions
            WHERE attempt_id IN (
                SELECT id FROM attempts WHERE event_participant_id IN (?, ?)
            )
        `).run(rollbackData.epId1, rollbackData.epId2);

        // Deliberate failure midway
        throw new Error("Simulated failure during reset transaction");

        // Steps 2-5 never execute
    });

    try {
        failingTransaction();
        assert(false, "Failing transaction should have thrown");
    } catch (e) {
        // Expected — transaction rolls back automatically
    }

    // Verify nothing was deleted (full rollback)
    const afterEP = db.prepare(`SELECT count(*) AS n FROM event_participants WHERE event_id = ?`).get(EVENT_ID).n;
    const afterAttempts = db.prepare(`SELECT count(*) AS n FROM attempts`).get().n;
    const afterSubmissions = db.prepare(`SELECT count(*) AS n FROM submissions`).get().n;
    const afterParticipants = db.prepare(`SELECT count(*) AS n FROM participants`).get().n;

    assert(afterEP === beforeEP, "event_participants intact after rollback");
    assert(afterAttempts === beforeAttempts, "attempts intact after rollback");
    assert(afterSubmissions === beforeSubmissions, "submissions intact after rollback");
    assert(afterParticipants === beforeParticipants, "participants intact after rollback");

    // Verify eight event-question associations still intact
    const rollbackEqCount = db.prepare(`SELECT count(*) AS n FROM event_questions WHERE event_id = ?`).get(EVENT_ID).n;
    assert(rollbackEqCount === 8, "Eight event-question associations intact after rollback");

    // Verify event still DRAFT
    const rollbackEventStatus = db.prepare(`SELECT status FROM events WHERE id = ?`).get(EVENT_ID).status;
    assert(rollbackEventStatus === "DRAFT", "Event remains DRAFT after rollback");

    // Clean up the rollback test data via a clean reset (now DRAFT, authenticated)
    const cleanupResponse = await fetchWithCookie("/api/admin/participants/reset", { method: "POST" }, token);
    assert(cleanupResponse.status === 200, "Cleanup reset returns 200");

    // Clean up admin session
    deleteAdminSession(session.sessionToken);

    console.log(`\n=== RESULTS: ${passed} passed, ${failed} failed ===`);
    if (failed > 0) process.exitCode = 1;
    db.close();
}

run().catch(error => {
    console.error("Test error:", error);
    process.exitCode = 1;
    db.close();
});
