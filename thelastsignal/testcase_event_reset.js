const assert = require("node:assert/strict");
const http = require("node:http");
const { randomUUID } = require("node:crypto");
const db = require("./database/db");
const { createAdminSession, deleteAdminSession } = require("./services/admin-auth");

const EVENT_ID = "last-signal";
const OTHER_EVENT_ID = "reset-isolation-event";
const BASE = process.env.TEST_BASE_URL || "http://localhost:3000";
const PORT = Number(process.env.TEST_PORT || 3000);
let passed = 0;
let failed = 0;

function check(condition, message) {
  console.log(`  ${condition ? "PASS" : "FAIL"}: ${message}`);
  if (condition) passed++; else failed++;
  assert.ok(condition, message);
}

async function request(path, options = {}, cookie = "") {
  const headers = { ...(options.headers || {}) };
  if (cookie) headers.Cookie = cookie;
  if (options.body && typeof options.body === "string" && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  const response = await fetch(`${BASE}${path}`, { ...options, headers });
  let body = {};
  try { body = await response.json(); } catch (_) {}
  return { status: response.status, body, response };
}

function openSse(route, cookie) {
  const events = [];
  const req = http.request({ host: "localhost", port: PORT, path: route, headers: { Cookie: cookie } });
  const responseReady = new Promise((resolve, reject) => {
    req.on("response", (response) => {
      response.setEncoding("utf8");
      let buffer = "";
      response.on("data", (chunk) => {
        buffer += chunk;
        let boundary;
        while ((boundary = buffer.indexOf("\n\n")) >= 0) {
          const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
          let name = "message", data = "";
          for (const line of frame.split("\n")) {
            if (line.startsWith("event: ")) name = line.slice(7);
            else if (line.startsWith("data: ")) data += line.slice(6);
          }
          if (data) { try { events.push({ name, data: JSON.parse(data) }); } catch (_) {} }
        }
      });
      resolve({ status: response.statusCode });
    });
    req.on("error", reject);
  });
  req.end();
  return {
    events, responseReady,
    async waitFor(predicate, timeout = 1500) {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const found = events.find(predicate);
        if (found) return found;
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      return null;
    },
    close() { req.destroy(); }
  };
}

function insertParticipant(id, name) {
  db.prepare("INSERT INTO participants (id, full_name) VALUES (?, ?)").run(id, name);
}

function insertRegistration(id, eventId, participantId, accessId) {
  db.prepare(`INSERT INTO event_participants (id,event_id,participant_id,access_id)
    VALUES (?,?,?,?)`).run(id, eventId, participantId, accessId);
}

function insertAttempt(id, epId, completed = false) {
  const now = "2030-01-01T10:00:00.000Z";
  db.prepare(`INSERT INTO attempts
    (id,event_participant_id,current_level,status,started_at,completed_at,duration_seconds,created_at)
    VALUES (?,?,?, ?, ?, ?, ?, ?)`)
    .run(id, epId, completed ? 8 : 2, completed ? "COMPLETED" : "IN_PROGRESS", now,
      completed ? "2030-01-01T10:20:00.000Z" : null, completed ? 1200 : null, now);
}

function insertSubmission(id, attemptId, key) {
  const questionId = db.prepare("SELECT id FROM questions WHERE slug='unknown-transmission'").get().id;
  db.prepare(`INSERT INTO submissions
    (id,attempt_id,question_id,submitted_answer,normalized_answer,is_correct,idempotency_key,submitted_at)
    VALUES (?,?,?,'HELP','HELP',1,?,'2030-01-01T10:05:00.000Z')`).run(id, attemptId, questionId, key);
}

function history(action, actor = "ADMIN") {
  db.prepare("INSERT INTO event_state_history (event_id,action,actor_type,created_at) VALUES (?,?,?,?)")
    .run(EVENT_ID, action, actor, new Date().toISOString());
}

function targetCounts() {
  return {
    registrations: db.prepare("SELECT count(*) n FROM event_participants WHERE event_id=?").get(EVENT_ID).n,
    attempts: db.prepare(`SELECT count(*) n FROM attempts a JOIN event_participants ep ON ep.id=a.event_participant_id WHERE ep.event_id=?`).get(EVENT_ID).n,
    submissions: db.prepare(`SELECT count(*) n FROM submissions s JOIN attempts a ON a.id=s.attempt_id JOIN event_participants ep ON ep.id=a.event_participant_id WHERE ep.event_id=?`).get(EVENT_ID).n
  };
}

function participantDataSnapshot() {
  return {
    registrations: db.prepare("SELECT * FROM event_participants WHERE event_id=? ORDER BY id").all(EVENT_ID),
    attempts: db.prepare(`SELECT a.* FROM attempts a JOIN event_participants ep ON ep.id=a.event_participant_id
      WHERE ep.event_id=? ORDER BY a.id`).all(EVENT_ID),
    submissions: db.prepare(`SELECT s.* FROM submissions s JOIN attempts a ON a.id=s.attempt_id
      JOIN event_participants ep ON ep.id=a.event_participant_id WHERE ep.event_id=? ORDER BY s.id`).all(EVENT_ID),
    participants: db.prepare("SELECT * FROM participants ORDER BY id").all()
  };
}

async function run() {
  console.log("\n=== EVENT RESET ===\n");
  const adminSession = createAdminSession();
  const adminCookie = `tls_admin_session=${adminSession.sessionToken}`;
  const oldSharedId = randomUUID(), oldSoloId = randomUUID();
  const sharedEpId = randomUUID(), soloEpId = randomUUID(), otherEpId = randomUUID();
  const sharedAttemptId = randomUUID(), soloAttemptId = randomUUID(), otherAttemptId = randomUUID();
  const rosterId = randomUUID();
  let participantStream;
  let adminStream;

  try {
    db.prepare(`DELETE FROM submissions WHERE attempt_id IN (
      SELECT a.id FROM attempts a JOIN event_participants ep ON ep.id=a.event_participant_id WHERE ep.event_id=?
    )`).run(EVENT_ID);
    db.prepare("DELETE FROM attempts WHERE event_participant_id IN (SELECT id FROM event_participants WHERE event_id=?)").run(EVENT_ID);
    db.prepare("DELETE FROM event_participants WHERE event_id=?").run(EVENT_ID);
    db.prepare(`UPDATE events SET status='DRAFT',started_at=NULL,paused_at=NULL,ended_at=NULL,winner_event_participant_id=NULL WHERE id=?`).run(EVENT_ID);
    db.prepare("INSERT INTO events (id,name,status,started_at,paused_at,ended_at) VALUES (?,?, 'ACTIVE',?,?,?)")
      .run(OTHER_EVENT_ID, "Unrelated event", "2030-01-01T09:00:00.000Z", null, null);
    insertParticipant(oldSharedId, "Shared Identity");
    insertParticipant(oldSoloId, "Event Only Identity");
    insertRegistration(sharedEpId, EVENT_ID, oldSharedId, "sharedidentity");
    insertRegistration(soloEpId, EVENT_ID, oldSoloId, "eventonlyidentity");
    insertRegistration(otherEpId, OTHER_EVENT_ID, oldSharedId, "sharedidentity-other-event");
    insertAttempt(sharedAttemptId, sharedEpId, false);
    insertAttempt(soloAttemptId, soloEpId, true);
    insertAttempt(otherAttemptId, otherEpId, false);
    insertSubmission(randomUUID(), sharedAttemptId, "shared-target-key");
    insertSubmission(randomUUID(), otherAttemptId, "shared-other-key");
    const now = new Date().toISOString();
    db.prepare("UPDATE events SET status='ACTIVE',started_at=?,paused_at=?,ended_at=?,winner_event_participant_id=? WHERE id=?")
      .run(now, now, null, soloEpId, EVENT_ID);
    history("START"); history("PAUSE"); history("RESUME");

    const anonymous = await request("/api/admin/event/reset", { method: "POST" });
    check(anonymous.status === 401, "Unauthenticated organiser cannot reset the event");

    const beforeConfig = db.prepare(`SELECT eq.sequence_number, q.slug, q.title, q.prompt, q.accepted_answers, q.story
      FROM event_questions eq JOIN questions q ON q.id=eq.question_id WHERE eq.event_id=? ORDER BY eq.sequence_number`).all(EVENT_ID);
    const priorHistory = db.prepare("SELECT id,event_id,action,actor_type,created_at FROM event_state_history WHERE event_id=? ORDER BY id").all(EVENT_ID);
    const lifecycleBeforeFailure = db.prepare("SELECT * FROM events WHERE id=?").get(EVENT_ID);
    const priorOther = db.prepare(`SELECT ep.*,a.current_level,a.status AS attempt_status,
      (SELECT count(*) FROM submissions WHERE attempt_id=a.id) AS submissions
      FROM event_participants ep JOIN attempts a ON a.event_participant_id=ep.id WHERE ep.id=?`).get(otherEpId);
    const participantsBefore = db.prepare("SELECT count(*) n FROM participants").get().n;
    const participantDataBeforeFailure = participantDataSnapshot();
    const trigger = db.prepare(`CREATE TRIGGER fail_event_reset_history BEFORE INSERT ON event_state_history
      WHEN NEW.event_id='${EVENT_ID}' AND NEW.action='RESET' BEGIN SELECT RAISE(ABORT,'deliberate reset failure'); END`);
    trigger.run();
    const failedReset = await request("/api/admin/event/reset", { method: "POST" }, adminCookie);
    db.prepare("DROP TRIGGER fail_event_reset_history").run();
    check(failedReset.status === 500 && targetCounts().registrations === 2
      && targetCounts().attempts === 2 && targetCounts().submissions === 1
      && JSON.stringify(participantDataSnapshot()) === JSON.stringify(participantDataBeforeFailure)
      && JSON.stringify(db.prepare("SELECT * FROM events WHERE id=?").get(EVENT_ID)) === JSON.stringify(lifecycleBeforeFailure)
      && JSON.stringify(db.prepare("SELECT id,event_id,action,actor_type,created_at FROM event_state_history WHERE event_id=? ORDER BY id").all(EVENT_ID)) === JSON.stringify(priorHistory)
      && db.prepare("SELECT status FROM events WHERE id=?").get(EVENT_ID).status === "ACTIVE"
      && db.prepare("SELECT count(*) n FROM event_state_history WHERE event_id=?").get(EVENT_ID).n === priorHistory.length,
    "A failure during RESET history insertion rolls back the lifecycle update and leaves participant records intact");

    const streamJoin = await request("/api/participant/join", {
      method: "POST", body: JSON.stringify({ accessId: "sharedidentity" })
    });
    const participantCookie = streamJoin.response.headers.get("set-cookie").split(";")[0];
    check(streamJoin.status === 200 && Boolean(participantCookie), "An old participant session is established before reset");
    participantStream = openSse("/api/participant/stream", participantCookie);
    const sseResponse = await participantStream.responseReady;
    check(sseResponse.status === 200, "Connected participant stream is active before reset");
    adminStream = openSse("/api/admin/events", adminCookie);
    const adminSseResponse = await adminStream.responseReady;
    check(adminSseResponse.status === 200, "Connected organiser stream is active before reset");
    const participantDataBeforeReset = participantDataSnapshot();
    const rosterBeforeReset = await request("/api/admin/participants", {}, adminCookie);
    check(rosterBeforeReset.status === 200 && rosterBeforeReset.body.count === 2,
      "Participant roster contains both original registrations before RESET EVENT");

    const [firstReset, duplicateReset] = await Promise.all([
      request("/api/admin/event/reset", { method: "POST" }, adminCookie),
      request("/api/admin/event/reset", { method: "POST" }, adminCookie)
    ]);
    const resetSuccess = firstReset.status === 200 ? firstReset : duplicateReset;
    const duplicateStatus = firstReset.status === 200 ? duplicateReset.status : firstReset.status;
    check(resetSuccess.status === 200, "Authenticated reset succeeds transactionally from ACTIVE");
    check(duplicateStatus === 409, "Concurrent duplicate reset cannot append a second invalid transition");
    check(resetSuccess.body.event.status === "DRAFT" && resetSuccess.body.preservedCount === 2,
      "Reset returns event to DRAFT and reports the two preserved registrations");
    const eventDetailsAfterReset = await request("/api/admin/event", {}, adminCookie);
    check(eventDetailsAfterReset.status === 200 && eventDetailsAfterReset.body.canReset === false,
      "Event details mark a fully fresh DRAFT event as not needing another reset");
    const eventAfter = db.prepare("SELECT id,name,status,started_at,paused_at,ended_at,winner_event_participant_id FROM events WHERE id=?").get(EVENT_ID);
    check(eventAfter.id === EVENT_ID && eventAfter.name === "THE LAST SIGNAL" && eventAfter.status === "DRAFT"
      && eventAfter.started_at === null && eventAfter.paused_at === null && eventAfter.ended_at === null
      && eventAfter.winner_event_participant_id === null,
    "Reset preserves event identity/name and clears status timestamps and winner state");
    const participantDataAfterReset = participantDataSnapshot();
    check(JSON.stringify(participantDataAfterReset.registrations) === JSON.stringify(participantDataBeforeReset.registrations)
      && JSON.stringify(participantDataAfterReset.participants) === JSON.stringify(participantDataBeforeReset.participants),
      "All registrations, Mission Access IDs, and participant identities remain byte-for-byte unchanged");
    const rosterAfterReset = await request("/api/admin/participants", {}, adminCookie);
    check(rosterAfterReset.status === 200 && rosterAfterReset.body.count === 2
      && rosterAfterReset.body.participants.some((p) => p.fullName === "Shared Identity" && p.currentLevel == null && p.attemptStatus == null)
      && rosterAfterReset.body.participants.some((p) => p.fullName === "Event Only Identity" && p.currentLevel == null && p.attemptStatus == null),
      "Participant roster retains the registered names and access IDs but shows cleared progress");
    check(JSON.stringify(db.prepare(`SELECT eq.sequence_number,q.slug,q.title,q.prompt,q.accepted_answers,q.story
      FROM event_questions eq JOIN questions q ON q.id=eq.question_id WHERE eq.event_id=? ORDER BY eq.sequence_number`).all(EVENT_ID)) === JSON.stringify(beforeConfig),
    "All eight challenge associations, story, prompts and accepted answers remain unchanged");
    check(targetCounts().registrations === 2 && targetCounts().attempts === 0 && targetCounts().submissions === 0
      && participantDataAfterReset.attempts.length === 0 && participantDataAfterReset.submissions.length === 0,
      "RESET EVENT removes every attempt and submission while retaining both registrations");
    check(db.prepare("SELECT count(*) n FROM participants").get().n === participantsBefore
      && db.prepare("SELECT count(*) n FROM participants WHERE id IN (?,?)").get(oldSharedId, oldSoloId).n === 2,
    "Participant identity records are retained, including identities not shared with another event");
    const organizerSession = await request("/api/admin/session", {}, adminCookie);
    check(organizerSession.status === 200 && organizerSession.body.authenticated === true,
      "RESET EVENT leaves the organiser session valid");
    const otherAfter = db.prepare(`SELECT ep.*,a.current_level,a.status AS attempt_status,
      (SELECT count(*) FROM submissions WHERE attempt_id=a.id) AS submissions
      FROM event_participants ep JOIN attempts a ON a.event_participant_id=ep.id WHERE ep.id=?`).get(otherEpId);
    check(JSON.stringify(otherAfter) === JSON.stringify(priorOther)
      && db.prepare("SELECT status FROM events WHERE id=?").get(OTHER_EVENT_ID).status === "ACTIVE",
    "Other event registration, attempt, submission and status remain untouched");
    const currentHistory = db.prepare("SELECT id,event_id,action,actor_type,created_at FROM event_state_history WHERE event_id=? ORDER BY id").all(EVENT_ID);
    check(currentHistory.length === priorHistory.length + 1
      && JSON.stringify(currentHistory.slice(0, -1)) === JSON.stringify(priorHistory)
      && currentHistory.at(-1).action === "RESET" && currentHistory.at(-1).actor_type === "ADMIN",
    "Existing event history is preserved and RESET / ADMIN is appended");
    const resetEventNotice = await participantStream.waitFor((item) => item.name === "event-state" && item.data.status === "DRAFT");
    check(Boolean(resetEventNotice) && resetEventNotice.data.action === "RESET" && /progress has been cleared/i.test(resetEventNotice.data.message),
      "Connected participants receive a reset notification without sensitive data");
    const dashboardResetNotice = await adminStream.waitFor((item) => item.name === "dashboard"
      && item.data.event?.status === "DRAFT" && item.data.registeredCount === 2 && item.data.canReset === false);
    check(Boolean(dashboardResetNotice), "Organiser SSE refreshes DRAFT status and preserved roster counts after reset");
    const oldSession = await request("/api/participant/session", {}, participantCookie);
    const oldAnswer = await request("/api/participant/answer", { method: "POST", body: JSON.stringify({ answer: "HELP" }) }, participantCookie);
    check(oldSession.status === 401 && oldSession.body.code === "PARTICIPANT_SESSION_RESET"
      && oldAnswer.status === 401 && oldAnswer.body.code === "PARTICIPANT_SESSION_RESET",
      "Old participant cookies cannot restore or submit the deleted attempts and receive the reset-specific response");
    const rosterRegistration = db.prepare("SELECT id, participant_id, access_id FROM event_participants WHERE event_id=? AND access_id=?").get(EVENT_ID, "sharedidentity");
    check(Boolean(rosterRegistration), "Existing Mission Access ID remains registered for the next run");

    const secondEmptyReset = await request("/api/admin/event/reset", { method: "POST" }, adminCookie);
    check(secondEmptyReset.status === 409, "A DRAFT event with a latest RESET history row rejects a redundant reset even when registrations remain");

    // Reset also works from PAUSED and ENDED, without weakening REOPEN rules.
    db.prepare("UPDATE events SET status='PAUSED',started_at=?,paused_at=? WHERE id=?").run(now, now, EVENT_ID);
    history("PAUSE");
    const pausedReset = await request("/api/admin/event/reset", { method: "POST" }, adminCookie);
    check(pausedReset.status === 200 && pausedReset.body.event.status === "DRAFT", "Reset is allowed from PAUSED");
    db.prepare("UPDATE events SET status='ENDED',started_at=?,ended_at=? WHERE id=?").run(now, now, EVENT_ID);
    history("END", "SYSTEM");
    const endedReset = await request("/api/admin/event/reset", { method: "POST" }, adminCookie);
    check(endedReset.status === 200 && endedReset.body.event.status === "DRAFT", "Reset is allowed from ENDED, including system-ended events");
    const systemReopen = await request("/api/admin/event/reopen", { method: "POST" }, adminCookie);
    check(systemReopen.status === 409, "Reset does not weaken automatic-END reopen restrictions");

    const csv = new FormData();
    csv.append("file", new Blob(["full_name\nNew Run Participant\n"], { type: "text/csv" }), "roster.csv");
    const imported = await request("/api/admin/participants/import", { method: "POST", body: csv }, adminCookie);
    check(imported.status === 200 && imported.body.importedCount === 1, "Fresh participant CSV import succeeds after reset");
    check((await request("/api/participant/join", { method: "POST", body: JSON.stringify({ accessId: "newrunparticipant" }) })).status === 400,
      "A registered participant still cannot join until the event is started");
    const started = await request("/api/admin/event/start", { method: "POST" }, adminCookie);
    const newJoin = await request("/api/participant/join", { method: "POST", body: JSON.stringify({ accessId: "newrunparticipant" }) });
    check(started.status === 200 && newJoin.status === 200, "A new run starts normally and accepts a newly imported participant");
    const oldCookieAfterStart = await request("/api/participant/session", {}, participantCookie);
    check(oldCookieAfterStart.status === 401 && oldCookieAfterStart.body.code === "PARTICIPANT_SESSION_RESET",
      "Old participant cookies remain invalid after the event starts again");
    const newParticipantCookie = newJoin.response.headers.get("set-cookie").split(";")[0];
    const newParticipantSession = await request("/api/participant/session", {}, newParticipantCookie);
    check(newParticipantSession.status === 200 && newParticipantSession.body.currentLevel === 0
      && newParticipantSession.body.elapsedSeconds < 5,
      "A new attempt on the next run starts with fresh progress and active time");
    const newAttempt = db.prepare("SELECT started_at FROM attempts WHERE event_participant_id=(SELECT id FROM event_participants WHERE event_id=? AND access_id='newrunparticipant')").get(EVENT_ID);
    const nextEventStart = db.prepare("SELECT started_at FROM events WHERE id=?").get(EVENT_ID).started_at;
    check(Boolean(newAttempt && Date.parse(newAttempt.started_at + "Z") >= Math.floor(Date.parse(nextEventStart) / 1000) * 1000),
      "New attempt start timestamp belongs to the new event run");

    const report = await request("/api/admin/dashboard", {}, adminCookie);
    const roster = await request("/api/admin/participants", {}, adminCookie);
    check(report.status === 200 && report.body.registeredCount === 3 && report.body.completedCount === 0
      && roster.body.participants.length === 3
      && roster.body.participants.some((p) => p.fullName === "Shared Identity" && p.attemptStatus == null),
      "Dashboard retains the original registrations with cleared results and includes the new participant");

    const [frontendResponse, pageResponse] = await Promise.all([fetch(`${BASE}/admin.js`), fetch(`${BASE}/admin`)]);
    const frontendText = await frontendResponse.text();
    const pageText = await pageResponse.text();
    check(frontendResponse.status === 200 && pageResponse.status === 200
      && /id="csvFile" type="file"/.test(pageText) && !/chooseCsvButton|CHOOSE CSV/.test(frontendText + pageText),
      "Organiser frontend retains the original native CSV picker without an extra chooser button");
    console.log(`\n=== RESULTS: ${passed} passed, ${failed} failed ===`);
    if (failed) process.exitCode = 1;
  } finally {
    if (participantStream) participantStream.close();
    if (adminStream) adminStream.close();
    deleteAdminSession(adminSession.sessionToken);
    db.prepare("DELETE FROM submissions WHERE attempt_id IN (SELECT a.id FROM attempts a JOIN event_participants ep ON ep.id=a.event_participant_id WHERE ep.event_id=?)").run(OTHER_EVENT_ID);
    db.prepare("DELETE FROM attempts WHERE event_participant_id IN (SELECT id FROM event_participants WHERE event_id=?)").run(OTHER_EVENT_ID);
    db.prepare("DELETE FROM event_participants WHERE event_id=?").run(OTHER_EVENT_ID);
    db.prepare("DELETE FROM events WHERE id=?").run(OTHER_EVENT_ID);
    db.close();
  }
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
