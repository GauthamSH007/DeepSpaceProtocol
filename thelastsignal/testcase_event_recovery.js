const assert = require("node:assert/strict");
const http = require("node:http");
const { randomUUID } = require("node:crypto");
const db = require("./database/db");
const { createAdminSession, deleteAdminSession } = require("./services/admin-auth");
const { calculatePauseAwareDuration } = require("./services/duration-calculation");

const EVENT_ID = "last-signal";
const BASE_URL = process.env.TEST_BASE_URL || "http://localhost:3000";
const TEST_PORT = Number(process.env.TEST_PORT || 3000);
let passed = 0;
let failed = 0;
const streams = [];

function check(ok, description) {
    console.log(`  ${ok ? "PASS" : "FAIL"}: ${description}`);
    if (ok) passed++; else failed++;
    assert.ok(ok, description);
}

async function request(route, options = {}, cookie = "") {
    const headers = { ...(options.headers || {}) };
    if (cookie) headers.Cookie = cookie;
    if (options.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
    const response = await fetch(`${BASE_URL}${route}`, { ...options, headers });
    let body = {};
    try { body = await response.json(); } catch (_) { /* Empty response */ }
    return { status: response.status, body, cookie: responseCookie(response, "tls_participant_session") };
}

function responseCookie(response, name) {
    const values = response.headers.getSetCookie ? response.headers.getSetCookie() : [response.headers.get("set-cookie") || ""];
    const value = values.find((item) => item && item.startsWith(`${name}=`));
    return value ? value.split(";")[0] : "";
}

function openSse(route, cookie = "") {
    const events = [];
    const req = http.request({
        host: "localhost", port: TEST_PORT, path: route,
        headers: cookie ? { Cookie: cookie } : {}
    });
    const ready = new Promise((resolve, reject) => {
        req.on("response", (response) => {
            if (response.statusCode !== 200) return resolve({ status: response.statusCode, events, close: () => req.destroy() });
            let buffer = "";
            let eventName = "message";
            response.setEncoding("utf8");
            response.on("data", (chunk) => {
                buffer += chunk;
                let boundary;
                while ((boundary = buffer.indexOf("\n\n")) >= 0) {
                    const frame = buffer.slice(0, boundary);
                    buffer = buffer.slice(boundary + 2);
                    const data = [];
                    eventName = "message";
                    for (const line of frame.split("\n")) {
                        if (line.startsWith("event: ")) eventName = line.slice(7);
                        else if (line.startsWith("data: ")) data.push(line.slice(6));
                    }
                    if (data.length) events.push({ event: eventName, data: JSON.parse(data.join("\n")) });
                }
            });
            resolve({ status: 200, events, close: () => req.destroy() });
        });
        req.on("error", reject);
    });
    req.end();
    return ready;
}

async function waitFor(stream, eventName, predicate = () => true) {
    for (let i = 0; i < 40; i++) {
        const found = stream.events.find((entry) => entry.event === eventName && predicate(entry.data));
        if (found) return found;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return null;
}

function register(name, accessId, level = null) {
    const participantId = randomUUID();
    const registrationId = randomUUID();
    db.prepare("INSERT INTO participants (id, full_name) VALUES (?, ?)").run(participantId, name);
    db.prepare(`INSERT INTO event_participants (id, event_id, participant_id, access_id)
        VALUES (?, ?, ?, ?)`)
        .run(registrationId, EVENT_ID, participantId, accessId);
    if (level === null) return { registrationId };

    const attemptId = randomUUID();
    if (level === 8) {
        db.prepare(`INSERT INTO attempts
            (id, event_participant_id, current_level, status, started_at, completed_at, duration_seconds)
            VALUES (?, ?, 8, 'COMPLETED', ?, ?, 777)`)
            .run(attemptId, registrationId, "2026-11-25T10:00:00.000Z", "2026-11-25T10:12:57.000Z");
    } else {
        db.prepare(`INSERT INTO attempts (id, event_participant_id, current_level, status, started_at)
            VALUES (?, ?, ?, 'IN_PROGRESS', ?)`)
            .run(attemptId, registrationId, level, "2026-11-25T10:00:00.000Z");
    }
    const questions = db.prepare("SELECT id FROM questions ORDER BY slug").all();
    const count = level === 8 ? 8 : level;
    for (let i = 0; i < count; i++) {
        db.prepare(`INSERT INTO submissions
            (id, attempt_id, question_id, submitted_answer, normalized_answer, is_correct, idempotency_key)
            VALUES (?, ?, ?, ?, ?, 1, ?)`)
            .run(randomUUID(), attemptId, questions[i].id, `answer-${i}`, `ANSWER-${i}`, `${accessId}-${i}`);
    }
    return { registrationId, attemptId };
}

function snapshotRecords() {
    return {
        registrations: db.prepare("SELECT * FROM event_participants WHERE event_id = ? ORDER BY id").all(EVENT_ID),
        attempts: db.prepare(`SELECT a.* FROM attempts a JOIN event_participants ep ON ep.id = a.event_participant_id
            WHERE ep.event_id = ? ORDER BY a.id`).all(EVENT_ID),
        submissions: db.prepare(`SELECT s.* FROM submissions s JOIN attempts a ON a.id = s.attempt_id
            JOIN event_participants ep ON ep.id = a.event_participant_id WHERE ep.event_id = ? ORDER BY s.id`).all(EVENT_ID)
    };
}

function insertHistory(action, actor, timestamp) {
    db.prepare(`INSERT INTO event_state_history (event_id, action, actor_type, created_at)
        VALUES (?, ?, ?, ?)`)
        .run(EVENT_ID, action, actor, timestamp);
}

function clearHistory() {
    db.prepare("DELETE FROM event_state_history WHERE event_id = ?").run(EVENT_ID);
}

function dateAt(hour, minute) {
    return `2032-06-15T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00.000Z`;
}

async function run() {
    console.log("\n=== MANUAL EVENT RECOVERY ===\n");
    // This suite is only run with DATABASE_PATH set by test-run-isolated.js.
    db.transaction(() => {
        db.prepare("DELETE FROM submissions").run();
        db.prepare("DELETE FROM attempts").run();
        db.prepare("DELETE FROM event_participants WHERE event_id = ?").run(EVENT_ID);
        db.prepare("DELETE FROM participants").run();
        clearHistory();
        db.prepare(`UPDATE events SET status = 'DRAFT', started_at = NULL, paused_at = NULL, ended_at = NULL WHERE id = ?`).run(EVENT_ID);
    })();

    const inProgress = register("Recovery In Progress", "recovery-in-progress", 2);
    const completed = register("Recovery Completed", "recovery-completed", 8);
    register("Recovery New Join", "recovery-new-join");
    const admin = createAdminSession();
    const adminCookie = `tls_admin_session=${admin.sessionToken}`;

    check((await request("/api/admin/event/reopen", { method: "POST" })).status === 401,
        "Unauthenticated organiser cannot reopen");
    check((await request("/api/admin/event/reopen", { method: "POST" }, adminCookie)).status === 409,
        "DRAFT event cannot be reopened");

    check((await request("/api/admin/event/start", { method: "POST" }, adminCookie)).status === 200,
        "DRAFT event can start through the existing lifecycle route");
    check((await request("/api/admin/event/reopen", { method: "POST" }, adminCookie)).status === 409,
        "ACTIVE event cannot be reopened");
    check((await request("/api/admin/event/pause", { method: "POST" }, adminCookie)).status === 200,
        "Active event can pause");
    check((await request("/api/admin/event/reopen", { method: "POST" }, adminCookie)).status === 409,
        "PAUSED event cannot be reopened");
    check((await request("/api/admin/event/resume", { method: "POST" }, adminCookie)).status === 200,
        "Paused event resumes through the existing lifecycle route");

    const inProgressJoin = await request("/api/participant/join", {
        method: "POST", body: JSON.stringify({ accessId: "recovery-in-progress" })
    });
    const inProgressCookie = inProgressJoin.cookie;
    const completedJoin = await request("/api/participant/join", {
        method: "POST", body: JSON.stringify({ accessId: "recovery-completed" })
    });
    check(Boolean(inProgressCookie) && inProgressJoin.body.currentLevel === 2,
        "Existing in-progress participant resumes at saved level");
    check(completedJoin.body.completed === true && Boolean(completedJoin.cookie),
        "Previously completed participant remains completed");

    const participantStream = await openSse("/api/participant/stream", inProgressCookie);
    const adminStream = await openSse("/api/admin/events", adminCookie);
    streams.push(participantStream, adminStream);
    check(participantStream.status === 200 && adminStream.status === 200,
        "Participant and organiser streams connect before recovery");

    const manualEnd = await request("/api/admin/event/end", { method: "POST" }, adminCookie);
    check(manualEnd.status === 200, "Organiser manually ends active event");
    const endedEventDetails = await request("/api/admin/event", {}, adminCookie);
    check(endedEventDetails.body.canReopen === true,
        "Organiser event details identify a manually ended event as recoverable");
    check(Boolean(await waitFor(participantStream, "event-state", (data) => data.status === "ENDED")),
        "Participant SSE receives manual END");
    check(Boolean(await waitFor(adminStream, "event-state", (data) => data.status === "ENDED")),
        "Organiser SSE receives manual END");
    check((await request("/api/admin/event/reopen", { method: "POST" })).status === 401,
        "Unauthenticated organiser cannot reopen an ENDED event");
    check((await request("/api/participant/answer", {
        method: "POST", body: JSON.stringify({ answer: "S4" })
    }, inProgressCookie)).status === 400, "Participant submissions remain blocked while ENDED");
    const timerWhileEnded = await request("/api/participant/session", {}, inProgressCookie);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const timerStillEnded = await request("/api/participant/session", {}, inProgressCookie);
    check(timerStillEnded.body.elapsedSeconds === timerWhileEnded.body.elapsedSeconds,
        "Server-reported participant timer stays frozen throughout manual END");

    const recordsBefore = JSON.stringify(snapshotRecords());
    const [reopenOne, reopenTwo] = await Promise.all([
        request("/api/admin/event/reopen", { method: "POST" }, adminCookie),
        request("/api/admin/event/reopen", { method: "POST" }, adminCookie)
    ]);
    check([reopenOne.status, reopenTwo.status].sort().join(",") === "200,409",
        "Concurrent duplicate reopen requests allow exactly one transition");
    check(db.prepare("SELECT status FROM events WHERE id = ?").get(EVENT_ID).status === "ACTIVE",
        "Successful recovery immediately changes event to ACTIVE");
    check(JSON.stringify(snapshotRecords()) === recordsBefore,
        "Reopen preserves registrations, attempts, submissions, completion timestamps and durations");
    const recoveryHistory = db.prepare(`SELECT action, actor_type FROM event_state_history
        WHERE event_id = ? ORDER BY id`).all(EVENT_ID);
    check(recoveryHistory.some((row) => row.action === "END" && row.actor_type === "ADMIN")
        && recoveryHistory.some((row) => row.action === "REOPEN" && row.actor_type === "ADMIN"),
    "REOPEN is recorded by ADMIN while original manual END remains in history");
    check(Boolean(await waitFor(participantStream, "event-state", (data) => data.status === "ACTIVE" && /reopen/i.test(data.message)))
        && Boolean(await waitFor(adminStream, "event-state", (data) => data.status === "ACTIVE" && /reopen/i.test(data.message))),
    "Participant and organiser SSE receive the explicit recovery notification");
    const timerAfterReopen = await request("/api/participant/session", {}, inProgressCookie);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const timerResumed = await request("/api/participant/session", {}, inProgressCookie);
    check(timerResumed.body.elapsedSeconds >= timerAfterReopen.body.elapsedSeconds + 1,
        "Server-reported participant timer resumes after REOPEN");

    const resumedSession = await request("/api/participant/session", {}, inProgressCookie);
    check(resumedSession.status === 200 && resumedSession.body.currentLevel === 2
        && resumedSession.body.challenge.sequenceNumber === 3,
    "Unfinished participant restores saved challenge after reopen");
    const resumeAnswer = await request("/api/participant/answer", {
        method: "POST", body: JSON.stringify({ answer: "S4" })
    }, inProgressCookie);
    check(resumeAnswer.body.correct === true && resumeAnswer.body.currentLevel === 3,
        "Unfinished participant can submit the next answer after reopen");
    const completedAnswer = await request("/api/participant/answer", {
        method: "POST", body: JSON.stringify({ answer: "anything" })
    }, completedJoin.cookie);
    check(completedAnswer.status === 400,
        "Completed participant remains completed and cannot submit after reopen");

    const newJoin = await request("/api/participant/join", {
        method: "POST", body: JSON.stringify({ accessId: "recovery-new-join" })
    });
    check(newJoin.status === 200 && newJoin.body.currentLevel === 0,
        "Registered participant without an attempt can join after reopen");

    check((await request("/api/admin/event/end", { method: "POST" }, adminCookie)).status === 200,
        "Repeated recovery cycle can be manually ended again");
    const secondReopen = await request("/api/admin/event/reopen", { method: "POST" }, adminCookie);
    check(secondReopen.status === 200, "Second legitimate manual END can be reopened");
    check(db.prepare(`SELECT count(*) n FROM event_state_history WHERE event_id = ? AND action = 'REOPEN'`).get(EVENT_ID).n === 2,
        "Repeated recovery creates a distinct REOPEN history row for each cycle");

    for (const answer of ["6KHZ", "500OHM", "3000MV", "1.592KOHM", "723HZ"]) {
        const result = await request("/api/participant/answer", {
            method: "POST", body: JSON.stringify({ answer })
        }, inProgressCookie);
        check(result.body.correct === true, `Recovered participant accepts next answer ${answer}`);
    }
    check(db.prepare("SELECT status FROM events WHERE id = ?").get(EVENT_ID).status === "ACTIVE",
        "Event does not auto-end while a registered participant remains unfinished");
    for (const answer of ["HELP", "A", "S4", "6KHZ", "500OHM", "3000MV", "1.592KOHM", "723HZ"]) {
        const result = await request("/api/participant/answer", {
            method: "POST", body: JSON.stringify({ answer })
        }, newJoin.cookie);
        check(result.body.correct === true, `Newly joined participant accepts answer ${answer}`);
    }
    check(db.prepare("SELECT status FROM events WHERE id = ?").get(EVENT_ID).status === "ENDED",
        "Automatic completion ends only after the final registered participant completes");
    const reopenCountBeforeAutoReject = db.prepare(`SELECT count(*) n FROM event_state_history
        WHERE event_id = ? AND action = 'REOPEN'`).get(EVENT_ID).n;
    const automaticReopen = await request("/api/admin/event/reopen", { method: "POST" }, adminCookie);
    check(automaticReopen.status === 409 && /automatically/i.test(automaticReopen.body.error),
        "System-ended event is permanently ended and reports why");
    check((await request("/api/admin/event", {}, adminCookie)).body.canReopen === false,
        "Organiser event details do not advertise an automatically ended event as recoverable");
    check(db.prepare(`SELECT count(*) n FROM event_state_history
        WHERE event_id = ? AND action = 'REOPEN'`).get(EVENT_ID).n === reopenCountBeforeAutoReject,
    "Rejected automatic recovery does not append history");

    // Deterministic history timelines cover END/REOPEN and mixed pause cycles.
    clearHistory();
    insertHistory("START", "ADMIN", dateAt(10, 0));
    insertHistory("END", "ADMIN", dateAt(10, 10));
    insertHistory("REOPEN", "ADMIN", dateAt(10, 30));
    check(calculatePauseAwareDuration(EVENT_ID, dateAt(10, 0), dateAt(10, 40)) === 20 * 60,
        "One 20-minute manual ended interval is excluded (40 elapsed => 20 active)");
    check(calculatePauseAwareDuration(EVENT_ID, dateAt(10, 0), dateAt(10, 9)) === 9 * 60,
        "Completion before manual END retains its original active duration");

    clearHistory();
    insertHistory("START", "ADMIN", dateAt(10, 0));
    insertHistory("END", "ADMIN", dateAt(10, 5));
    insertHistory("REOPEN", "ADMIN", dateAt(10, 15));
    insertHistory("END", "ADMIN", dateAt(10, 25));
    insertHistory("REOPEN", "ADMIN", dateAt(10, 40));
    check(calculatePauseAwareDuration(EVENT_ID, dateAt(10, 0), dateAt(10, 50)) === 25 * 60,
        "Multiple manual END/REOPEN intervals are excluded exactly once");

    clearHistory();
    insertHistory("START", "ADMIN", dateAt(10, 0));
    insertHistory("PAUSE", "ADMIN", dateAt(10, 5));
    insertHistory("RESUME", "ADMIN", dateAt(10, 10));
    insertHistory("END", "ADMIN", dateAt(10, 15));
    insertHistory("REOPEN", "ADMIN", dateAt(10, 20));
    insertHistory("PAUSE", "ADMIN", dateAt(10, 25));
    insertHistory("RESUME", "ADMIN", dateAt(10, 30));
    insertHistory("END", "ADMIN", dateAt(10, 35));
    insertHistory("REOPEN", "ADMIN", dateAt(10, 45));
    check(calculatePauseAwareDuration(EVENT_ID, dateAt(10, 0), dateAt(10, 55)) === 30 * 60,
        "Combined repeated PAUSE/RESUME and END/REOPEN cycles are subtracted correctly");
    check(calculatePauseAwareDuration(EVENT_ID, dateAt(10, 0), dateAt(10, 0)) === 0,
        "Duration calculation never returns a negative value");

    // SQLite CURRENT_TIMESTAMP is UTC text without a timezone marker. Force a
    // non-UTC host zone to catch accidental local-time interpretation.
    const priorTimezone = process.env.TZ;
    process.env.TZ = "Asia/Kolkata";
    clearHistory();
    insertHistory("START", "ADMIN", "2030-01-01 10:00:00");
    check(calculatePauseAwareDuration(EVENT_ID, "2030-01-01 10:00:00", "2030-01-01T10:10:00.000Z") === 10 * 60,
        "SQLite naive UTC attempt start does not add the host timezone offset");

    clearHistory();
    insertHistory("START", "ADMIN", "2030-01-01 10:00:00");
    insertHistory("PAUSE", "ADMIN", "2030-01-01 10:10:00");
    insertHistory("RESUME", "ADMIN", "2030-01-01T10:40:00.000Z");
    insertHistory("END", "ADMIN", "2030-01-01 10:50:00");
    insertHistory("REOPEN", "ADMIN", "2030-01-01T11:20:00.000Z");
    check(calculatePauseAwareDuration(EVENT_ID, "2030-01-01 10:00:00", "2030-01-01T11:30:00.000Z") === 30 * 60,
        "Mixed SQLite UTC and ISO timestamps exclude repeated pause and ended intervals correctly");
    if (priorTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = priorTimezone;

    deleteAdminSession(admin.sessionToken);
    console.log(`\n=== RESULTS: ${passed} passed, ${failed} failed ===`);
    if (failed) process.exitCode = 1;
}

run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
}).finally(() => {
    for (const stream of streams) stream.close();
    db.close();
});
