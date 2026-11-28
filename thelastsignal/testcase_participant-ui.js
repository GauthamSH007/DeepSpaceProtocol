const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const appSource = fs.readFileSync(require("node:path").join(__dirname, "public/app.js"), "utf8");
const pageSource = fs.readFileSync(require("node:path").join(__dirname, "public/index.html"), "utf8");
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

function browser({ currentLevel = 0, completed = false, elapsedSeconds = 0, hash = "", resetInvalidated = false } = {}) {
  const ids = ["timer", "join", "game", "done", "finalStory", "finalTime", "participantLogout", "organiserAccess", "playerLabel", "eventStateLabel", "connectionState", "feedback", "storyLine", "levelLabel", "question", "bar", "answer", "submitBtn", "startBtn", "playerId", "joinMsg", "joinForm", "answerForm", "missionStatus"];
  const elements = new Map(ids.map((id) => [id, makeElement(id)]));
  const listeners = {};
  const timers = [];
  const streams = [];
  const calls = [];
  const alerts = [];
  const state = { currentLevel, completed, elapsedSeconds, authenticated: !resetInvalidated, resetInvalidated, answers: 0, joins: 0, eventStatus: "ACTIVE" };
  const location = { pathname: "/", hash };
  const historyEntries = [{ hash, state: null }];
  let historyIndex = 0;

  const document = {
    getElementById: (id) => elements.get(id) || null,
    addEventListener: (name, fn) => { listeners[`document:${name}`] = fn; },
    createElement: () => makeElement("notice"),
    body: { appendChild() {} }
  };
  const window = {
    location,
    setTimeout(fn, delay) { const timer = { fn, delay, cancelled: false }; timers.push(timer); return timer; },
    clearTimeout(timer) { if (timer) timer.cancelled = true; },
    setInterval(fn) { const timer = { fn, interval: true }; timers.push(timer); return timer; },
    clearInterval(timer) { if (timer) timer.cancelled = true; },
    addEventListener: (name, fn) => { listeners[`window:${name}`] = fn; },
    alert(message) { alerts.push(message); },
    history: {
      pushState(value, _, url) { historyEntries.splice(historyIndex + 1); historyEntries.push({ hash: url.slice(url.indexOf("#")), state: value }); historyIndex++; location.hash = historyEntries[historyIndex].hash; },
      replaceState(value, _, url) { const marker = url.indexOf("#"); const hashValue = marker < 0 ? "" : url.slice(marker); historyEntries[historyIndex] = { hash: hashValue, state: value }; location.hash = hashValue; }
    }
  };

  class FakeEventSource {
    static CLOSED = 2;
    constructor(url) { this.url = url; this.readyState = 1; this.listeners = {}; streams.push(this); }
    addEventListener(name, fn) { this.listeners[name] = fn; }
    close() { this.readyState = FakeEventSource.CLOSED; }
  }

  async function fetch(url, options = {}) {
    calls.push({ url, options });
    const pathname = String(url).split("?")[0];
    const query = String(url).includes("?") ? new URLSearchParams(String(url).split("?")[1]) : new URLSearchParams();
    let body = {};
    let status = 200;
    if (pathname.endsWith("/join")) state.joins++;
    else if (pathname.endsWith("/logout")) { state.authenticated = false; body = { success: true }; }
    else if (pathname.endsWith("/events")) body = { event: { status: state.eventStatus } };
    else if (pathname.endsWith("/session")) {
      if (state.resetInvalidated) {
        status = 401;
        body = { code: "PARTICIPANT_SESSION_RESET", error: "The event has been reset by the organiser. Your previous progress has been cleared. Please log in again when the organiser starts the event." };
      }
      else if (!state.authenticated) { status = 401; body = { error: "No active mission session. Please initialise your mission." }; }
      else {
        const totalChallenges = 8;
        const max = state.completed ? totalChallenges : Math.min(totalChallenges, state.currentLevel + 1);
        const asked = Number(query.get("level"));
        const viewLevel = query.has("level") && Number.isInteger(asked) && asked >= 1 && asked <= max ? asked : (state.completed ? null : max);
        body = {
          status: state.completed ? "COMPLETED" : "IN_PROGRESS", currentLevel: state.currentLevel,
          viewLevel, totalChallenges, elapsedSeconds: state.elapsedSeconds, durationSeconds: state.elapsedSeconds,
          participantName: "Test Engineer", challenge: viewLevel ? { sequenceNumber: viewLevel, title: `Level ${viewLevel}`, prompt: `Prompt ${viewLevel}` } : null
        };
      }
    } else if (pathname.endsWith("/answer")) {
      state.answers++;
      if (options.body && JSON.parse(options.body).answer === "HELP") {
        state.currentLevel++;
        state.completed = state.currentLevel === 8;
        body = { correct: true, completed: state.completed, currentLevel: state.currentLevel, story: "Level restored." };
      } else body = { correct: false, message: "Incorrect answer. Please try again." };
    }
    return { ok: status >= 200 && status < 300, status, async json() { return body; } };
  }

  const sandbox = { document, window, fetch, EventSource: FakeEventSource, URLSearchParams, console, setTimeout: window.setTimeout, clearTimeout: window.clearTimeout };
  vm.runInNewContext(appSource, sandbox, { filename: "public/app.js" });
  return {
    elements, listeners, timers, streams, calls, alerts, state, location, historyEntries,
    async boot() { await listeners["document:DOMContentLoaded"](); },
    async back() { if (historyIndex > 0) { historyIndex--; location.hash = historyEntries[historyIndex].hash; await listeners["window:popstate"](); } },
    async forward() { if (historyIndex < historyEntries.length - 1) { historyIndex++; location.hash = historyEntries[historyIndex].hash; await listeners["window:popstate"](); } }
  };
}

function makeElement(id) {
  const classes = new Set(id === "join" ? [] : ["hidden"]);
  return {
    id, textContent: "", className: "", value: "", disabled: false, style: {}, listeners: {},
    classList: {
      add(name) { classes.add(name); }, remove(name) { classes.delete(name); },
      contains(name) { return classes.has(name); }, toggle(name, force) { if (force === undefined ? !classes.has(name) : force) classes.add(name); else classes.delete(name); }
    },
    addEventListener(name, fn) { this.listeners[name] = fn; },
    setAttribute() {}, focus() {}, select() {}, remove() {}
  };
}

async function run() {
  console.log("\n=== PARTICIPANT UI BEHAVIOUR ===\n");

  await check("logout control is scoped to the mission-complete panel and organiser link starts on Mission Access", async () => {
    const donePanel = pageSource.match(/<section id="done"[\s\S]*?<\/section>/)?.[0] || "";
    assert.match(donePanel, /id="participantLogout"/);
    assert.match(pageSource, /<nav id="organiserAccess"/);
  });

  await check("timer formats 30 seconds as HH:MM:SS", async () => {
    const app = browser({ elapsedSeconds: 30 }); await app.boot(); assert.equal(app.elements.get("timer").textContent, "00:00:30");
  });
  await check("timer formats 5 minutes 30 seconds as HH:MM:SS", async () => {
    const app = browser({ elapsedSeconds: 330 }); await app.boot(); assert.equal(app.elements.get("timer").textContent, "00:05:30");
  });
  await check("timer formats 1 hour 5 minutes as HH:MM:SS", async () => {
    const app = browser({ elapsedSeconds: 3900 }); await app.boot(); assert.equal(app.elements.get("timer").textContent, "01:05:00");
  });
  await check("timer formats 10 hours 2 minutes 9 seconds as HH:MM:SS", async () => {
    const app = browser({ elapsedSeconds: 36129 }); await app.boot(); assert.equal(app.elements.get("timer").textContent, "10:02:09");
  });
  await check("server active-duration snapshots initialize the display while paused state freezes interpolation", async () => {
    const app = browser({ elapsedSeconds: 330 }); await app.boot();
    assert.equal(app.elements.get("timer").textContent, "00:05:30");
    app.state.eventStatus = "PAUSED";
    app.streams[0].listeners.snapshot({ data: JSON.stringify({ event: { status: "PAUSED" } }) });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(app.elements.get("timer").textContent, "00:05:30");
    app.state.elapsedSeconds = 333;
    app.state.eventStatus = "ACTIVE";
    app.streams[0].listeners["event-state"]({ data: JSON.stringify({ status: "ACTIVE", event: { status: "ACTIVE" }, message: "Mission resumed." }) });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(app.elements.get("timer").textContent, "00:05:33");
  });
  await check("success feedback remains on the answered level until delayed progression, then clears", async () => {
    const app = browser(); await app.boot();
    const form = app.elements.get("answerForm");
    app.elements.get("answer").value = "HELP";
    await form.listeners.submit({ preventDefault() {} });
    assert.match(app.elements.get("levelLabel").textContent, /LEVEL 01/);
    assert.match(app.elements.get("feedback").textContent, /next challenge unlocked/i);
    assert.equal(app.elements.get("storyLine").textContent, "Level restored.");
    assert.equal(app.elements.get("submitBtn").disabled, true);
    await form.listeners.submit({ preventDefault() {} });
    assert.equal(app.state.answers, 1, "duplicate submit during the transition must be ignored");
    const transition = app.timers.find((item) => item.delay === 1500 && !item.cancelled);
    await transition.fn();
    assert.match(app.elements.get("levelLabel").textContent, /LEVEL 02/);
    assert.equal(app.elements.get("feedback").textContent, "");
    assert.equal(app.elements.get("storyLine").textContent, "");
  });
  await check("incorrect answer feedback is transient and newer feedback survives an older dismissal", async () => {
    const app = browser(); await app.boot();
    const form = app.elements.get("answerForm");
    app.elements.get("answer").value = "WRONG";
    await form.listeners.submit({ preventDefault() {} });
    const oldTimer = app.timers.find((item) => item.delay === 4000 && !item.cancelled);
    assert.match(app.elements.get("feedback").textContent, /Incorrect answer/);
    app.elements.get("answer").value = "STILL WRONG";
    await form.listeners.submit({ preventDefault() {} });
    const newMessage = app.elements.get("feedback").textContent;
    oldTimer.fn();
    assert.equal(app.elements.get("feedback").textContent, newMessage);
    const currentTimer = app.timers.filter((item) => item.delay === 4000 && !item.cancelled).at(-1);
    currentTimer.fn();
    assert.equal(app.elements.get("feedback").textContent, "");
  });
  await check("Back and Forward navigate unlocked challenges without joining or resubmitting", async () => {
    const app = browser(); await app.boot();
    app.elements.get("answer").value = "HELP";
    await app.elements.get("answerForm").listeners.submit({ preventDefault() {} });
    await app.timers.filter((item) => item.delay === 1500 && !item.cancelled).at(-1).fn();
    assert.equal(app.location.hash, "#level-2");
    const joins = app.state.joins, answers = app.state.answers;
    await app.back(); assert.match(app.elements.get("levelLabel").textContent, /LEVEL 01/);
    await app.forward(); assert.match(app.elements.get("levelLabel").textContent, /LEVEL 02/);
    assert.equal(app.state.joins, joins); assert.equal(app.state.answers, answers);
  });
  await check("Back and Forward traverse several unlocked challenges without duplicate history entries", async () => {
    const app = browser(); await app.boot();
    const form = app.elements.get("answerForm"), input = app.elements.get("answer");
    for (let level = 1; level <= 2; level++) {
      input.value = "HELP";
      await form.listeners.submit({ preventDefault() {} });
      await app.timers.filter((item) => item.delay === 1500 && !item.cancelled).at(-1).fn();
    }
    assert.equal(app.location.hash, "#level-3");
    await app.back(); assert.match(app.elements.get("levelLabel").textContent, /LEVEL 02/);
    await app.back(); assert.match(app.elements.get("levelLabel").textContent, /LEVEL 01/);
    await app.forward(); assert.match(app.elements.get("levelLabel").textContent, /LEVEL 02/);
    await app.forward(); assert.match(app.elements.get("levelLabel").textContent, /LEVEL 03/);
    assert.equal(app.state.answers, 2);
    assert.equal(app.historyEntries.length, 3);
  });
  await check("refresh restores requested valid server-side progress", async () => {
    const app = browser({ currentLevel: 1, hash: "#level-1" }); await app.boot();
    assert.match(app.elements.get("levelLabel").textContent, /LEVEL 01/);
    assert.equal(app.state.currentLevel, 1);
    assert.ok(app.calls.some((call) => call.url === "/api/participant/session?level=1"));
  });
  await check("a locked history request is replaced with the latest server-authorized challenge", async () => {
    const app = browser({ currentLevel: 1, hash: "#level-8" }); await app.boot();
    assert.match(app.elements.get("levelLabel").textContent, /LEVEL 02/);
    assert.equal(app.location.hash, "#level-2");
  });
  await check("completed participants can revisit earlier levels with answer controls disabled", async () => {
    const app = browser({ currentLevel: 8, completed: true, elapsedSeconds: 600, hash: "#level-1" }); await app.boot();
    assert.match(app.elements.get("levelLabel").textContent, /LEVEL 01/);
    assert.equal(app.elements.get("submitBtn").disabled, true);
    assert.equal(app.state.answers, 0);
  });
  await check("organiser access is hidden while playing and completed logout returns to Mission Access", async () => {
    const app = browser({ currentLevel: 8, completed: true, elapsedSeconds: 600 });
    await app.boot();
    assert.equal(app.elements.get("organiserAccess").classList.contains("hidden"), true);
    assert.equal(app.elements.get("done").classList.contains("hidden"), false);
    await app.elements.get("participantLogout").listeners.click();
    assert.equal(app.calls.some((call) => call.url === "/api/participant/logout" && call.options.method === "POST"), true);
    assert.equal(app.elements.get("join").classList.contains("hidden"), false);
    assert.equal(app.elements.get("done").classList.contains("hidden"), true);
    assert.equal(app.elements.get("organiserAccess").classList.contains("hidden"), false);
    assert.equal(app.state.completed, true, "logout must preserve the server-recorded completion");
  });
  await check("RESET SSE warns connected participants and returns them to Mission Access", async () => {
    const app = browser({ currentLevel: 1 }); await app.boot();
    app.elements.get("playerId").value = "stale-id";
    app.streams[0].listeners["event-state"]({ data: JSON.stringify({ status: "DRAFT", action: "RESET", event: { status: "DRAFT" }, message: "Mission Control reset the event." }) });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(app.alerts[0], "The event has been reset by the organiser. Your previous progress has been cleared. Please log in again when the organiser starts the event.");
    assert.equal(app.elements.get("join").classList.contains("hidden"), false);
    assert.equal(app.elements.get("game").classList.contains("hidden"), true);
    assert.equal(app.elements.get("playerId").value, "");
    assert.equal(app.calls.some((call) => call.url === "/api/participant/logout"), true);
    assert.equal(app.streams[0].readyState, 2);
  });
  await check("refresh or reconnect with an invalidated old session shows the reset warning", async () => {
    const refreshed = browser({ resetInvalidated: true });
    await refreshed.boot();
    assert.equal(refreshed.alerts[0], "The event has been reset by the organiser. Your previous progress has been cleared. Please log in again when the organiser starts the event.");
    assert.equal(refreshed.elements.get("join").classList.contains("hidden"), false);
    const reconnected = browser();
    await reconnected.boot();
    reconnected.state.authenticated = false;
    reconnected.state.resetInvalidated = true;
    reconnected.streams[0].listeners.error();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reconnected.alerts[0], refreshed.alerts[0]);
    assert.equal(reconnected.elements.get("join").classList.contains("hidden"), false);
  });

  console.log(`\n=== RESULTS: ${passed} passed, ${failed} failed ===`);
  if (failed) process.exitCode = 1;
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
