const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "public/admin.js"), "utf8");
const html = fs.readFileSync(path.join(__dirname, "public/admin.html"), "utf8");
const ids = [
  "loginPanel", "dashboard", "loginForm", "loginButton", "adminPassword", "loginMessage", "logoutButton",
  "openReportButton", "reportSection", "reportUpdated", "eventName", "eventStatus", "connectionState",
  "dashboardMessage", "registeredCount", "startedCount", "completedCount", "notStartedCount",
  "startEventButton", "pauseEventButton", "resumeEventButton", "endEventButton", "reopenEventButton", "resetEventButton",
  "importForm", "csvFile", "importButton", "resetButton", "importMessage",
  "participantRows", "leaderboardRows"
];
let passed = 0, failed = 0;

function check(ok, description) {
  console.log(`  ${ok ? "PASS" : "FAIL"}: ${description}`);
  if (ok) passed++; else failed++;
  assert.ok(ok, description);
}

function element(id) {
  const classes = new Set(id === "dashboard" || id === "reportSection" ? ["hidden"] : []);
  return {
    id, textContent: "", value: "", disabled: false, files: [], listeners: {}, clickCount: 0, children: [],
    classList: {
      add(name) { classes.add(name); }, remove(name) { classes.delete(name); }, contains(name) { return classes.has(name); },
      toggle(name, force) { if (force === undefined ? !classes.has(name) : force) classes.add(name); else classes.delete(name); }
    },
    addEventListener(name, fn) { this.listeners[name] = fn; }, click() { this.clickCount++; },
    reset() { const file = elements.get("csvFile"); file.files = []; file.value = ""; },
    replaceChildren(...items) { this.children = items; }, appendChild(child) { this.children.push(child); },
    scrollIntoView() {}
  };
}

const elements = new Map(ids.map((id) => [id, element(id)]));
const listeners = {};
const requests = [];
const streams = [];
let authenticated = false;
let importedFile = null;
let confirmedText = "";
let resetPerformed = false;

class TestFormData {
  constructor() { this.values = []; }
  append(name, value) { this.values.push([name, value]); }
}
class TestEventSource {
  static CLOSED = 2;
  constructor(url) { this.url = url; this.readyState = 1; this.listeners = {}; streams.push(this); }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  close() { this.readyState = TestEventSource.CLOSED; }
}

function response(status, value) { return { ok: status >= 200 && status < 300, status, async json() { return value; } }; }
async function fetch(url, options = {}) {
  requests.push({ url, options });
  if (url === "/api/admin/session") return authenticated ? response(200, { authenticated: true }) : response(401, { authenticated: false });
  if (url === "/api/admin/login") { authenticated = true; return response(200, { success: true }); }
  if (url === "/api/admin/logout") { authenticated = false; return response(200, { success: true }); }
  if (url === "/api/admin/dashboard") return response(200, { event: { id: "last-signal", name: "THE LAST SIGNAL", status: "DRAFT" }, registeredCount: 0, startedCount: 0, completedCount: 0, progress: 0 });
  if (url === "/api/admin/participants") return response(200, { participants: [], count: 0 });
  if (url === "/api/admin/leaderboard") return response(200, { leaderboard: [] });
  if (url === "/api/admin/event") return response(200, { event: { id: "last-signal", name: "THE LAST SIGNAL", status: "DRAFT" }, challenges: [], canReopen: false, canReset: !resetPerformed });
  if (url === "/api/admin/participants/import") {
    importedFile = options.body.values.find((pair) => pair[0] === "file")?.[1];
    return response(200, { message: "1 participant imported.", importedCount: 1 });
  }
  if (url === "/api/admin/event/reset") { resetPerformed = true; return response(200, { message: "Event reset to DRAFT.", event: { id: "last-signal", status: "DRAFT", canReset: false } }); }
  return response(200, { success: true, event: { id: "last-signal", name: "THE LAST SIGNAL", status: "DRAFT" } });
}

const document = {
  getElementById(id) { return elements.get(id) || null; },
  addEventListener(name, fn) { listeners[name] = fn; },
  createElement(id) { return element(id); }
};
const window = {
  confirm(text) { confirmedText = text; return true; },
  addEventListener() {}
};
vm.runInNewContext(source, { document, window, fetch, FormData: TestFormData, EventSource: TestEventSource, console });

async function run() {
  console.log("\n=== ORGANISER UI BEHAVIOUR ===\n");
  listeners.DOMContentLoaded();
  await new Promise((resolve) => setImmediate(resolve));
  await elements.get("loginForm").listeners.submit({ preventDefault() {} });

  check(/<input id="csvFile" type="file"[^>]*required/.test(html) && !/chooseCsvButton|CHOOSE CSV/.test(html + source),
    "the original native file input is retained without a redundant chooser button");
  const file = { name: "participants.csv", type: "text/csv" };
  elements.get("csvFile").files = [file];
  check(elements.get("csvFile").disabled === false, "native CSV file input is available in DRAFT");

  await elements.get("importForm").listeners.submit({ preventDefault() {} });
  check(importedFile === file && requests.some((item) => item.url === "/api/admin/participants/import"),
    "Selected file is passed to the existing protected participant-import endpoint");
  check(elements.get("importMessage").textContent === "1 participant imported.",
    "Successful import feedback is shown and dashboard reload follows");
  check(elements.get("csvFile").files.length === 0, "Native file input selection clears after successful import");

  streams[0].listeners.snapshot({ data: JSON.stringify({
    event: { id: "last-signal", name: "THE LAST SIGNAL", status: "ACTIVE" },
    dashboard: { event: { id: "last-signal", name: "THE LAST SIGNAL", status: "ACTIVE" }, registeredCount: 1, startedCount: 0, completedCount: 0 },
    participants: [], leaderboard: []
  }) });
  check(elements.get("csvFile").disabled && elements.get("importButton").disabled,
    "Native CSV picker and import are disabled outside DRAFT");

  elements.get("resetEventButton").listeners.click();
  await new Promise((resolve) => setImmediate(resolve));
  check(/returns this event to DRAFT/i.test(confirmedText) && /registrations.*will be preserved/i.test(confirmedText)
    && /attempts, submissions.*progress will be cleared/i.test(confirmedText),
    "RESET EVENT confirmation distinguishes preserved registrations from cleared progress");
  check(requests.some((item) => item.url === "/api/admin/event/reset" && item.options.method === "POST"),
    "Confirmed RESET EVENT calls its separate lifecycle endpoint");
  check(elements.get("resetEventButton").classList.contains("hidden"), "RESET EVENT control hides when the event is already fresh");

  console.log(`\n=== RESULTS: ${passed} passed, ${failed} failed ===`);
  if (failed) process.exitCode = 1;
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
