const { randomUUID } = require("crypto");
const db = require("./database/db");
const {
    createAdminSession,
    deleteAdminSession
} = require("./services/admin-auth");

const EVENT_ID = "last-signal";

let passed = 0;
let failed = 0;
let adminToken = null;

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
    const response = await fetch(`http://localhost:3000${path}`, {
        ...options,
        headers
    });
    const text = await response.text();
    let body = null;
    try {
        body = JSON.parse(text);
    } catch (e) {
        body = text;
    }
    return { status: response.status, body };
}

async function fetchAuth(path, options = {}) {
    const headers = { "Content-Type": "application/json", ...options.headers };
    if (adminToken) headers.Cookie = `tls_admin_session=${adminToken}`;
    const response = await fetch(`http://localhost:3000${path}`, {
        ...options,
        headers
    });
    const text = await response.text();
    let body = null;
    try {
        body = JSON.parse(text);
    } catch (e) {
        body = text;
    }
    return { status: response.status, body };
}

// ---- Test data setup ----

function insertTestParticipants() {
    const p1 = randomUUID();
    const p2 = randomUUID();
    const p3 = randomUUID();
    const ep1 = randomUUID();
    const ep2 = randomUUID();
    const ep3 = randomUUID();
    const a1 = randomUUID();
    const a2 = randomUUID();
    const a3 = randomUUID();

    db.prepare(`INSERT INTO participants (id, full_name, created_at) VALUES (?, ?, CURRENT_TIMESTAMP)`)
        .run(p1, "Alpha One");
    db.prepare(`INSERT INTO participants (id, full_name, created_at) VALUES (?, ?, CURRENT_TIMESTAMP)`)
        .run(p2, "Beta Two");
    db.prepare(`INSERT INTO participants (id, full_name, created_at) VALUES (?, ?, CURRENT_TIMESTAMP)`)
        .run(p3, "Gamma Three");

    db.prepare(`INSERT INTO event_participants (id, event_id, participant_id, access_id, registered_at) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)`)
        .run(ep1, EVENT_ID, p1, "alphaone");
    db.prepare(`INSERT INTO event_participants (id, event_id, participant_id, access_id, registered_at) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)`)
        .run(ep2, EVENT_ID, p2, "betatwo");
    db.prepare(`INSERT INTO event_participants (id, event_id, participant_id, access_id, registered_at) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)`)
        .run(ep3, EVENT_ID, p3, "gammathree");

    // Alpha One: completed all 8, duration 3600s
    db.prepare(`INSERT INTO attempts (id, event_participant_id, current_level, status, started_at, completed_at, duration_seconds, created_at) VALUES (?, ?, 8, 'COMPLETED', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 3600, CURRENT_TIMESTAMP)`)
        .run(a1, ep1);

    // Beta Two: in progress at level 3
    db.prepare(`INSERT INTO attempts (id, event_participant_id, current_level, status, started_at, created_at) VALUES (?, ?, 3, 'IN_PROGRESS', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`)
        .run(a2, ep2);

    // Gamma Three: not started (no attempt)
    // no attempt row

    return { p1, p2, p3, ep1, ep2, ep3, a1, a2, a3 };
}

async function run() {
    console.log("\n=== PHASE 4 — ORGANISER APIS TESTS ===\n");

    // Create admin session
    const session = createAdminSession();
    adminToken = session.sessionToken;
    console.log("Admin session created.");

    // Insert test participants
    const testData = insertTestParticipants();

    // ---- TEST GROUP 1: Authentication ----
    console.log("\n--- GROUP 1: Authentication ---");

    // 1a. Unauthenticated dashboard
    const unauthDashboard = await fetchRaw("/api/admin/dashboard");
    assert(unauthDashboard.status === 401, "Unauthenticated dashboard returns 401");

    // 1b. Unauthenticated event details
    const unauthEvent = await fetchRaw("/api/admin/event");
    assert(unauthEvent.status === 401, "Unauthenticated event returns 401");

    // 1c. Unauthenticated participants
    const unauthParticipants = await fetchRaw("/api/admin/participants");
    assert(unauthParticipants.status === 401, "Unauthenticated participants returns 401");

    // 1d. Unauthenticated leaderboard
    const unauthLeaderboard = await fetchRaw("/api/admin/leaderboard");
    assert(unauthLeaderboard.status === 401, "Unauthenticated leaderboard returns 401");

    // 1e. Unauthenticated event start
    const unauthStart = await fetchRaw("/api/admin/event/start", { method: "POST" });
    assert(unauthStart.status === 401, "Unauthenticated event start returns 401");

    // ---- TEST GROUP 2: Dashboard ----
    console.log("\n--- GROUP 2: Dashboard ---");

    // Event is currently DRAFT
    const dashboard = await fetchAuth("/api/admin/dashboard");
    assert(dashboard.status === 200, "Dashboard returns 200");
    assert(dashboard.body.success === true, "Dashboard success=true");
    assert(dashboard.body.event.id === EVENT_ID, "Dashboard event id correct");
    assert(dashboard.body.event.name === "THE LAST SIGNAL", "Dashboard event name correct");
    assert(dashboard.body.event.status === "DRAFT", "Dashboard event status DRAFT");
    assert(dashboard.body.registeredCount === 3, "Dashboard registered count = 3");
    assert(dashboard.body.completedCount === 1, "Dashboard completed count = 1");
    assert(dashboard.body.progress === 33, "Dashboard progress = 33% (1 of 3)");

    // ---- TEST GROUP 3: Event details ----
    console.log("\n--- GROUP 3: Event details ---");

    const eventDetails = await fetchAuth("/api/admin/event");
    assert(eventDetails.status === 200, "Event details returns 200");
    assert(eventDetails.body.success === true, "Event details success=true");
    assert(eventDetails.body.event.id === EVENT_ID, "Event details id correct");
    assert(eventDetails.body.event.status === "DRAFT", "Event details status DRAFT");
    assert(Array.isArray(eventDetails.body.challenges), "Challenges is an array");
    assert(eventDetails.body.challenges.length === 8, "Eight challenges returned");

    // Verify order
    const expectedOrder = [
        "unknown-transmission", "locked-circuit", "sensor-failure", "lost-frequency",
        "power-failure", "orbital-telemetry", "deep-space-link", "final-transmission"
    ];
    const actualOrder = eventDetails.body.challenges.map(c => c.slug);
    for (let i = 0; i < expectedOrder.length; i++) {
        assert(actualOrder[i] === expectedOrder[i], `Challenge ${i + 1} is ${expectedOrder[i]}`);
    }

    // Verify accepted answers NOT exposed
    const hasAcceptedAnswers = eventDetails.body.challenges.some(c => c.accepted_answers || c.accepted);
    assert(!hasAcceptedAnswers, "Accepted answers not exposed in event details");

    // Verify challenge fields
    const first = eventDetails.body.challenges[0];
    assert(first.sequenceNumber === 1, "First challenge sequence number = 1");
    assert(first.title === "LEVEL 01 / UNKNOWN TRANSMISSION", "First challenge title correct");
    assert(typeof first.prompt === "string" && first.prompt.length > 0, "First challenge prompt present");
    assert(typeof first.story === "string" && first.story.length > 0, "First challenge story present");

    const last = eventDetails.body.challenges[7];
    assert(last.sequenceNumber === 8, "Last challenge sequence number = 8");
    assert(last.slug === "final-transmission", "Last challenge is final-transmission");
    assert(last.title === "LEVEL 08 / FINAL TRANSMISSION", "Last challenge title is LEVEL 08");

    // ---- TEST GROUP 4: Participants ----
    console.log("\n--- GROUP 4: Participants ---");

    const participants = await fetchAuth("/api/admin/participants");
    assert(participants.status === 200, "Participants returns 200");
    assert(participants.body.success === true, "Participants success=true");
    assert(participants.body.count === 3, "Participant count = 3");
    assert(Array.isArray(participants.body.participants), "Participants is an array");
    assert(participants.body.participants.length === 3, "Three participant entries");

    // Verify progress details
    const alpha = participants.body.participants.find(p => p.fullName === "Alpha One");
    assert(alpha !== undefined, "Alpha One found");
    assert(alpha.currentLevel === 8, "Alpha One current level = 8");
    assert(alpha.attemptStatus === "COMPLETED", "Alpha One attempt status = COMPLETED");
    assert(alpha.durationSeconds === 3600, "Alpha One duration = 3600s");

    const beta = participants.body.participants.find(p => p.fullName === "Beta Two");
    assert(beta !== undefined, "Beta Two found");
    assert(beta.currentLevel === 3, "Beta Two current level = 3");
    assert(beta.attemptStatus === "IN_PROGRESS", "Beta Two attempt status = IN_PROGRESS");
    assert(beta.completedAt === null, "Beta Two completedAt = null");

    const gamma = participants.body.participants.find(p => p.fullName === "Gamma Three");
    assert(gamma !== undefined, "Gamma Three found");
    assert(gamma.currentLevel === null || gamma.currentLevel === 0, "Gamma Three current level = null/0");
    assert(gamma.attemptStatus === null, "Gamma Three attempt status = null (no attempt)");

    // Verify no sensitive data exposed
    const hasPasswordHash = participants.body.participants.some(p => p.passwordHash || p.tokenHash || p.sessionToken);
    assert(!hasPasswordHash, "No sensitive auth data exposed in participants");

    // ---- TEST GROUP 5: Leaderboard ----
    console.log("\n--- GROUP 5: Leaderboard ---");

    const leaderboard = await fetchAuth("/api/admin/leaderboard");
    assert(leaderboard.status === 200, "Leaderboard returns 200");
    assert(leaderboard.body.success === true, "Leaderboard success=true");
    assert(Array.isArray(leaderboard.body.leaderboard), "Leaderboard is an array");

    // Only completed participants appear
    assert(leaderboard.body.leaderboard.length === 1, "Only completed participants in leaderboard");
    const entry = leaderboard.body.leaderboard[0];
    assert(entry.rank === 1, "First rank = 1");
    assert(entry.fullName === "Alpha One", "Alpha One ranked first");
    assert(entry.durationSeconds === 3600, "Duration = 3600s");

    // No invented times for unfinished participants
    const unfinished = leaderboard.body.leaderboard.some(l => l.fullName === "Beta Two" || l.fullName === "Gamma Three");
    assert(!unfinished, "Unfinished participants not in leaderboard");

    // ---- TEST GROUP 6: Event state transitions ----
    console.log("\n--- GROUP 6: Event state transitions ---");

    // 6a. Start: DRAFT -> ACTIVE
    const startResult = await fetchAuth("/api/admin/event/start", { method: "POST" });
    console.log("  DEBUG start result:", JSON.stringify(startResult));
    assert(startResult.status === 200, "Start returns 200");
    assert(startResult.body.success === true, "Start success=true");
    assert(startResult.body.event.status === "ACTIVE", "Event status = ACTIVE after start");

    // Verify state history
    const historyAfterStart = db.prepare(`SELECT count(*) AS n FROM event_state_history WHERE event_id = ? AND action = 'START'`).get(EVENT_ID).n;
    assert(historyAfterStart >= 1, "START recorded in event_state_history");

    // 6b. Start again while ACTIVE -> should fail
    const startAgain = await fetchAuth("/api/admin/event/start", { method: "POST" });
    assert(startAgain.status === 400, "Start while ACTIVE returns 400");
    assert(startAgain.body.error && startAgain.body.error.includes("ACTIVE"), "Error mentions ACTIVE");

    // 6c. Pause: ACTIVE -> PAUSED
    const pauseResult = await fetchAuth("/api/admin/event/pause", { method: "POST" });
    assert(pauseResult.status === 200, "Pause returns 200");
    assert(pauseResult.body.success === true, "Pause success=true");
    assert(pauseResult.body.event.status === "PAUSED", "Event status = PAUSED after pause");

    const historyAfterPause = db.prepare(`SELECT count(*) AS n FROM event_state_history WHERE event_id = ? AND action = 'PAUSE'`).get(EVENT_ID).n;
    assert(historyAfterPause >= 1, "PAUSE recorded in event_state_history");

    // 6d. Pause again while PAUSED -> should fail
    const pauseAgain = await fetchAuth("/api/admin/event/pause", { method: "POST" });
    assert(pauseAgain.status === 400, "Pause while PAUSED returns 400");

    // 6e. Resume: PAUSED -> ACTIVE
    const resumeResult = await fetchAuth("/api/admin/event/resume", { method: "POST" });
    assert(resumeResult.status === 200, "Resume returns 200");
    assert(resumeResult.body.success === true, "Resume success=true");
    assert(resumeResult.body.event.status === "ACTIVE", "Event status = ACTIVE after resume");

    const historyAfterResume = db.prepare(`SELECT count(*) AS n FROM event_state_history WHERE event_id = ? AND action = 'RESUME'`).get(EVENT_ID).n;
    assert(historyAfterResume >= 1, "RESUME recorded in event_state_history");

    // 6f. Resume again while ACTIVE -> should fail
    const resumeAgain = await fetchAuth("/api/admin/event/resume", { method: "POST" });
    assert(resumeAgain.status === 400, "Resume while ACTIVE returns 400");

    // 6g. End while not all completed -> should fail
    const endEarly = await fetchAuth("/api/admin/event/end", { method: "POST" });
    assert(endEarly.status === 400, "End before all complete returns 400");
    assert(endEarly.body.error && endEarly.body.error.includes("participants"), "Error mentions participants");

    // 6h. Complete Beta Two and Gamma Three, then end
    // Mark Beta Two as completed
    db.prepare(`UPDATE attempts SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP, duration_seconds = 4200 WHERE id = ?`).run(testData.a2);
    // Create attempt for Gamma Three
    const a3 = randomUUID();
    const ep3 = testData.ep3;
    db.prepare(`INSERT INTO attempts (id, event_participant_id, current_level, status, started_at, completed_at, duration_seconds, created_at) VALUES (?, ?, 8, 'COMPLETED', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 4800, CURRENT_TIMESTAMP)`)
        .run(a3, ep3);

    const endResult = await fetchAuth("/api/admin/event/end", { method: "POST" });
    assert(endResult.status === 200, "End returns 200 when all complete");
    assert(endResult.body.success === true, "End success=true");
    assert(endResult.body.event.status === "ENDED", "Event status = ENDED after end");

    const historyAfterEnd = db.prepare(`SELECT count(*) AS n FROM event_state_history WHERE event_id = ? AND action = 'END'`).get(EVENT_ID).n;
    assert(historyAfterEnd >= 1, "END recorded in event_state_history");

    // 6i. End again while ENDED -> should fail
    const endAgain = await fetchAuth("/api/admin/event/end", { method: "POST" });
    assert(endAgain.status === 400, "End while ENDED returns 400");

    // 6j. Start while ENDED -> should fail
    const startAfterEnd = await fetchAuth("/api/admin/event/start", { method: "POST" });
    assert(startAfterEnd.status === 400, "Start while ENDED returns 400");

    // ---- TEST GROUP 7: Dashboard after transitions ----
    console.log("\n--- GROUP 7: Dashboard consistency ---");

    const finalDashboard = await fetchAuth("/api/admin/dashboard");
    assert(finalDashboard.status === 200, "Final dashboard returns 200");
    assert(finalDashboard.body.event.status === "ENDED", "Dashboard shows ENDED");
    assert(finalDashboard.body.completedCount === 3, "Dashboard completed count = 3");
    assert(finalDashboard.body.progress === 100, "Dashboard progress = 100%");

    // ---- TEST GROUP 8: Leaderboard with multiple completions ----
    console.log("\n--- GROUP 8: Leaderboard ordering ---");

    const finalLeaderboard = await fetchAuth("/api/admin/leaderboard");
    assert(finalLeaderboard.status === 200, "Final leaderboard returns 200");
    assert(finalLeaderboard.body.leaderboard.length === 3, "All 3 completed in leaderboard");
    
    // Verify ranking order (shortest duration first)
    const durations = finalLeaderboard.body.leaderboard.map(l => l.durationSeconds);
    for (let i = 1; i < durations.length; i++) {
        assert(durations[i] >= durations[i - 1], `Leaderboard rank ${i + 1} duration >= rank ${i} duration`);
    }
    assert(finalLeaderboard.body.leaderboard[0].fullName === "Alpha One", "Alpha One (3600s) ranked first");
    assert(finalLeaderboard.body.leaderboard[1].fullName === "Beta Two", "Beta Two (4200s) ranked second");
    assert(finalLeaderboard.body.leaderboard[2].fullName === "Gamma Three", "Gamma Three (4800s) ranked third");

    // ---- TEST GROUP 9: Event state history completeness ----
    console.log("\n--- GROUP 9: Event state history ---");

    const history = db.prepare(`
        SELECT action, actor_type, created_at
        FROM event_state_history
        WHERE event_id = ?
        ORDER BY id
    `).all(EVENT_ID);

    const actions = history.map(h => h.action);
    assert(actions.includes("START"), "START in history");
    assert(actions.includes("PAUSE"), "PAUSE in history");
    assert(actions.includes("RESUME"), "RESUME in history");
    assert(actions.includes("END"), "END in history");
    assert(history.every(h => h.actor_type === "ADMIN"), "All history entries actor_type = ADMIN");
    assert(history.every(h => h.created_at !== null), "All history entries have created_at");

    // ---- TEST GROUP 10: Database consistency ----
    console.log("\n--- GROUP 10: Database consistency ---");

    const eventStatus = db.prepare(`SELECT status FROM events WHERE id = ?`).get(EVENT_ID).status;
    assert(eventStatus === "ENDED", "Event status = ENDED in DB");

    const eqCount = db.prepare(`SELECT count(*) AS n FROM event_questions WHERE event_id = ?`).get(EVENT_ID).n;
    assert(eqCount === 8, "Eight event-question associations intact");

    const qCount = db.prepare(`SELECT count(*) AS n FROM questions`).get().n;
    assert(qCount === 8, "Eight questions in questions table");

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
