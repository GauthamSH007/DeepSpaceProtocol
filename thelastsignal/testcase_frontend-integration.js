const assert = require("node:assert/strict");

const BASE = process.env.TEST_BASE_URL || "http://localhost:3000";
let passed = 0;
let failed = 0;

async function check(label, run) {
  try {
    await run();
    passed++;
    console.log(`  PASS: ${label}`);
  } catch (error) {
    failed++;
    console.log(`  FAIL: ${label} (${error.message})`);
  }
}

async function fetchText(path) {
  const response = await fetch(`${BASE}${path}`);
  return { response, text: await response.text() };
}

async function fetchJson(path, options = {}, cookie = "") {
  const headers = { ...(options.headers || {}) };
  if (cookie) headers.Cookie = cookie;
  if (options.body && !(options.body instanceof FormData)) headers["Content-Type"] = "application/json";
  const response = await fetch(`${BASE}${path}`, { ...options, headers });
  let body = {};
  try { body = await response.json(); } catch (_) { /* Non-JSON error body */ }
  return { response, body };
}

function responseCookie(response, name) {
  const raw = response.headers.get("set-cookie") || "";
  const match = raw.match(new RegExp(`(?:^|,\\s*)${name}=([^;]+)`));
  return match ? `${name}=${match[1]}` : "";
}

async function run() {
  console.log("\n=== FRONTEND/API INTEGRATION ===\n");

  await check("participant root page is separate from organiser page", async () => {
    const { response, text } = await fetchText("/");
    assert.equal(response.status, 200);
    assert.match(text, /MISSION ACCESS/);
    assert.doesNotMatch(text, /id="dashboard"|Organiser password/);
  });
  await check("organiser route serves its separate page", async () => {
    const { response, text } = await fetchText("/admin");
    assert.equal(response.status, 200);
    assert.match(text, /id="loginPanel"/);
    assert.match(text, /id="dashboard" class="hidden"/);
  });
  await check("organiser APIs deny anonymous requests", async () => {
    const { response } = await fetchJson("/api/admin/participants");
    assert.equal(response.status, 401);
  });
  await check("participant session denies anonymous requests", async () => {
    const { response } = await fetchJson("/api/participant/session");
    assert.equal(response.status, 401);
  });

  const badLogin = await fetchJson("/api/admin/login", {
    method: "POST", body: JSON.stringify({ password: "wrong-integration-password" })
  });
  await check("invalid organiser password is rejected", async () => assert.equal(badLogin.response.status, 401));

  const goodLogin = await fetchJson("/api/admin/login", {
    method: "POST", body: JSON.stringify({ password: "isolated-integration-password" })
  });
  const adminCookie = responseCookie(goodLogin.response, "tls_admin_session");
  await check("valid organiser password establishes a session", async () => {
    assert.equal(goodLogin.response.status, 200);
    assert.ok(adminCookie);
    const session = await fetchJson("/api/admin/session", {}, adminCookie);
    assert.equal(session.body.authenticated, true);
  });

  const csv = new FormData();
  csv.append("file", new Blob(["full_name\nIntegration Tester\n"], { type: "text/csv" }), "participants.csv");
  const imported = await fetchJson("/api/admin/participants/import", { method: "POST", body: csv }, adminCookie);
  await check("CSV import uses the protected full_name upload route", async () => {
    assert.equal(imported.response.status, 200);
    assert.equal(imported.body.importedCount, 1);
  });

  const started = await fetchJson("/api/admin/event/start", { method: "POST" }, adminCookie);
  await check("organiser can start the seeded DRAFT event", async () => assert.equal(started.response.status, 200));
  const lateCsv = new FormData();
  lateCsv.append("file", new Blob(["full_name\nLate Participant\n"], { type: "text/csv" }), "late.csv");
  const lateImport = await fetchJson("/api/admin/participants/import", { method: "POST", body: lateCsv }, adminCookie);
  const rosterWhileActive = await fetchJson("/api/admin/participants", {}, adminCookie);
  await check("participant import remains blocked outside DRAFT without partial rows", async () => {
    assert.equal(lateImport.response.status, 400);
    assert.equal(rosterWhileActive.body.count, 1);
  });

  const join = await fetchJson("/api/participant/join", {
    method: "POST", body: JSON.stringify({ accessId: "integrationtester" })
  });
  const participantCookie = responseCookie(join.response, "tls_participant_session");
  await check("participant can join using the registered Mission Access ID", async () => {
    assert.equal(join.response.status, 200);
    assert.ok(participantCookie);
  });

  let session = await fetchJson("/api/participant/session", {}, participantCookie);
  await check("current challenge is returned without answer-validation data", async () => {
    assert.equal(session.response.status, 200);
    assert.equal(session.body.challenge.sequenceNumber, 1);
    assert.match(session.body.challenge.prompt, /distress transmission/i);
    assert.equal(JSON.stringify(session.body).includes("accepted"), false);
  });

  const wrong = await fetchJson("/api/participant/answer", {
    method: "POST", body: JSON.stringify({ answer: "NOT THE ANSWER" })
  }, participantCookie);
  await check("incorrect answers are reported without advancing", async () => {
    assert.equal(wrong.response.status, 200);
    assert.equal(wrong.body.correct, false);
    assert.equal(wrong.body.currentLevel, 0);
  });

  const firstCorrect = await fetchJson("/api/participant/answer", {
    method: "POST", body: JSON.stringify({ answer: "HELP" })
  }, participantCookie);
  await check("correct answer advances to the next server-selected challenge", async () => {
    assert.equal(firstCorrect.body.correct, true);
    session = await fetchJson("/api/participant/session", {}, participantCookie);
    assert.equal(session.body.currentLevel, 1);
    assert.equal(session.body.challenge.sequenceNumber, 2);
  });

  await check("history can revisit an unlocked challenge without changing server progress", async () => {
    const previous = await fetchJson("/api/participant/session?level=1", {}, participantCookie);
    assert.equal(previous.response.status, 200);
    assert.equal(previous.body.viewLevel, 1);
    assert.equal(previous.body.challenge.sequenceNumber, 1);
    assert.equal(previous.body.currentLevel, 1);
  });
  await check("history requests for locked challenges resolve to the latest unlocked level", async () => {
    const locked = await fetchJson("/api/participant/session?level=8", {}, participantCookie);
    assert.equal(locked.response.status, 200);
    assert.equal(locked.body.viewLevel, 2);
    assert.equal(locked.body.challenge.sequenceNumber, 2);
    assert.equal(locked.body.currentLevel, 1);
  });
  await check("participant client uses transient feedback, HH:MM:SS and guarded browser history", async () => {
    const { text } = await fetchText("/app.js");
    assert.match(text, /function formatDuration\(seconds\)[\s\S]*?join\(\":\"\)/);
    assert.match(text, /dismissAfter/);
    assert.match(text, /window\.addEventListener\("popstate"/);
    assert.match(text, /api\(`\/api\/participant\/session\$\{query\}`\)/);
    assert.match(text, /writeLevelHistory\(session\.viewLevel/);
  });

  const paused = await fetchJson("/api/admin/event/pause", { method: "POST" }, adminCookie);
  const blockedAnswer = await fetchJson("/api/participant/answer", {
    method: "POST", body: JSON.stringify({ answer: "A" })
  }, participantCookie);
  const resumed = await fetchJson("/api/admin/event/resume", { method: "POST" }, adminCookie);
  await check("pause blocks answers and resume restores the active event", async () => {
    assert.equal(paused.response.status, 200);
    assert.equal(blockedAnswer.response.status, 400);
    assert.equal(resumed.response.status, 200);
  });

  let finalResult;
  for (const answer of ["A", "S4", "6KHZ", "500OHM", "3000MV", "1.592KOHM", "723HZ"]) {
    finalResult = await fetchJson("/api/participant/answer", {
      method: "POST", body: JSON.stringify({ answer })
    }, participantCookie);
  }
  await check("Level 08 completion restores the completed session and ends the all-finished event", async () => {
    assert.equal(finalResult.body.correct, true);
    assert.equal(finalResult.body.completed, true);
    assert.equal(finalResult.body.eventEnded, true);
    session = await fetchJson("/api/participant/session", {}, participantCookie);
    assert.equal(session.body.status, "COMPLETED");
    assert.equal(session.body.challenge, null);
    const dashboard = await fetchJson("/api/admin/dashboard", {}, adminCookie);
    assert.equal(dashboard.body.event.status, "ENDED");
    assert.equal(dashboard.body.completedCount, 1);
  });
  await check("completed participants may revisit an unlocked challenge without changing completion", async () => {
    const prior = await fetchJson("/api/participant/session?level=1", {}, participantCookie);
    assert.equal(prior.body.status, "COMPLETED");
    assert.equal(prior.body.viewLevel, 1);
    assert.equal(prior.body.challenge.sequenceNumber, 1);
    const stillCompleted = await fetchJson("/api/participant/session", {}, participantCookie);
    assert.equal(stillCompleted.body.status, "COMPLETED");
    assert.equal(stillCompleted.body.durationSeconds, session.body.durationSeconds);
  });

  const participantLogout = await fetchJson("/api/participant/logout", { method: "POST" }, participantCookie);
  const participantAfterLogout = await fetchJson("/api/participant/session", {}, participantCookie);
  await check("participant logout invalidates the session while preserving the completed result", async () => {
    assert.equal(participantLogout.response.status, 200);
    assert.equal(participantAfterLogout.response.status, 401);
    const leaderboardAfterLogout = await fetchJson("/api/admin/leaderboard", {}, adminCookie);
    assert.equal(leaderboardAfterLogout.body.leaderboard.length, 1);
    assert.equal(leaderboardAfterLogout.body.leaderboard[0].fullName, "Integration Tester");
    assert.equal(leaderboardAfterLogout.body.leaderboard[0].durationSeconds, session.body.durationSeconds);
  });

  const board = await fetchJson("/api/admin/leaderboard", {}, adminCookie);
  await check("organiser report endpoints return completed participant ranking", async () => {
    assert.equal(board.response.status, 200);
    assert.equal(board.body.leaderboard.length, 1);
    assert.equal(board.body.leaderboard[0].fullName, "Integration Tester");
  });

  const reset = await fetchJson("/api/admin/participants/reset", { method: "POST" }, adminCookie);
  await check("participant reset remains blocked after event end", async () => assert.equal(reset.response.status, 400));

  const logout = await fetchJson("/api/admin/logout", { method: "POST" }, adminCookie);
  const postLogout = await fetchJson("/api/admin/participants", {}, adminCookie);
  await check("logout invalidates the organiser session", async () => {
    assert.equal(logout.response.status, 200);
    assert.equal(postLogout.response.status, 401);
  });

  console.log(`\n=== RESULTS: ${passed} passed, ${failed} failed ===`);
  if (failed) process.exitCode = 1;
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
