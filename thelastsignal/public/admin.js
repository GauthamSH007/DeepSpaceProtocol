(() => {
  const $ = (id) => document.getElementById(id);
  let stream = null;
  let authenticated = false;
  let eventInfo = null;
  let dashboardInfo = null;
  let participants = [];
  let leaderboard = [];

  async function request(url, options = {}) {
    const response = await fetch(url, { credentials: "same-origin", ...options });
    let data;
    try { data = await response.json(); } catch (_) { data = {}; }
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
    return data;
  }

  function message(id, text, kind = "") {
    const element = $(id);
    element.textContent = text || "";
    element.className = `feedback ${kind}`.trim();
  }

  function setAuthenticated(value) {
    authenticated = value;
    $("loginPanel").classList.toggle("hidden", value);
    $("dashboard").classList.toggle("hidden", !value);
  }

  async function checkSession() {
    try {
      const data = await request("/api/admin/session");
      if (data.authenticated) {
        setAuthenticated(true);
        await loadReport(false);
        connectStream();
      } else setAuthenticated(false);
    } catch (_) {
      setAuthenticated(false);
    }
  }

  async function login(event) {
    event.preventDefault();
    const button = $("loginButton");
    button.disabled = true;
    message("loginMessage", "Authenticating with Mission Control…");
    try {
      await request("/api/admin/login", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: $("adminPassword").value })
      });
      $("adminPassword").value = "";
      // Confirm the server stored a valid session before exposing any dashboard.
      const session = await request("/api/admin/session");
      if (!session.authenticated) throw new Error("The organiser session could not be confirmed.");
      setAuthenticated(true);
      message("loginMessage", "");
      await loadReport(false);
      connectStream();
    } catch (error) {
      closeStream();
      setAuthenticated(false);
      message("loginMessage", error.message, "bad");
    } finally {
      button.disabled = false;
    }
  }

  function closeStream() {
    if (stream) stream.close();
    stream = null;
  }

  async function logout() {
    closeStream();
    try { await request("/api/admin/logout", { method: "POST" }); }
    catch (error) { message("loginMessage", error.message, "bad"); }
    eventInfo = dashboardInfo = null;
    participants = leaderboard = [];
    $("reportSection").classList.add("hidden");
    setAuthenticated(false);
    message("loginMessage", "You have been logged out.", "good");
  }

  function connectStream() {
    if (!authenticated || (stream && stream.readyState !== EventSource.CLOSED)) return;
    $("connectionState").textContent = "CONNECTING…";
    stream = new EventSource("/api/admin/events");
    stream.addEventListener("snapshot", (event) => {
      try {
        const data = JSON.parse(event.data);
        applyUpdate(data);
      } catch (_) { message("dashboardMessage", "Unable to read the live dashboard update.", "bad"); }
    });
    stream.addEventListener("dashboard", (event) => {
      try { dashboardInfo = JSON.parse(event.data); renderMetrics(); renderControls(); }
      catch (_) { /* Ignore malformed transient updates. */ }
    });
    stream.addEventListener("participants", (event) => {
      try { participants = JSON.parse(event.data); renderMetrics(); renderParticipants(); renderControls(); }
      catch (_) { /* Ignore malformed transient updates. */ }
    });
    stream.addEventListener("leaderboard", (event) => {
      try { leaderboard = JSON.parse(event.data); renderLeaderboard(); }
      catch (_) { /* Ignore malformed transient updates. */ }
    });
    stream.addEventListener("event-state", (event) => {
      try {
        const data = JSON.parse(event.data);
        eventInfo = data.event || eventInfo;
        renderControls();
        if (data.message) message("dashboardMessage", data.message, "good");
      } catch (_) { /* Ignore malformed transient updates. */ }
    });
    stream.onopen = () => { $("connectionState").textContent = "LIVE UPDATES CONNECTED"; };
    stream.onerror = () => {
      $("connectionState").textContent = stream && stream.readyState === EventSource.CLOSED ? "DISCONNECTED" : "RECONNECTING…";
      if (stream && stream.readyState === EventSource.CLOSED) stream = null;
    };
  }

  function applyUpdate(data) {
    if (data.dashboard) dashboardInfo = data.dashboard;
    if (data.event) eventInfo = data.event;
    if (data.participants) participants = data.participants;
    if (data.leaderboard) leaderboard = data.leaderboard;
    render();
  }

  async function loadReport(show = true) {
    if (!authenticated) return;
    if (show) $("reportSection").classList.remove("hidden");
    message("dashboardMessage", "Loading current event report…");
    try {
      const [dashboard, roster, board, event] = await Promise.all([
        request("/api/admin/dashboard"), request("/api/admin/participants"),
        request("/api/admin/leaderboard"), request("/api/admin/event")
      ]);
      dashboardInfo = {
        event: dashboard.event,
        registeredCount: dashboard.registeredCount,
        startedCount: roster.participants.filter((item) => item.attemptStatus).length,
        completedCount: dashboard.completedCount,
        progress: dashboard.progress
      };
      eventInfo = { ...event.event, challengeCount: (event.challenges || []).length, canReopen: event.canReopen === true, canReset: event.canReset === true };
      participants = roster.participants || [];
      leaderboard = board.leaderboard || [];
      render();
      message("dashboardMessage", "Report refreshed from Mission Control.", "good");
    } catch (error) {
      message("dashboardMessage", error.message, "bad");
      if (/unauthorised|session/i.test(error.message)) {
        closeStream();
        setAuthenticated(false);
      }
    }
  }

  function render() {
    if (!authenticated) return;
    renderMetrics(); renderControls(); renderParticipants(); renderLeaderboard();
    $("reportUpdated").textContent = `Updated ${new Date().toLocaleTimeString()}`;
  }

  function renderMetrics() {
    const registered = Number(dashboardInfo?.registeredCount ?? participants.length);
    const started = Number(dashboardInfo?.startedCount ?? participants.filter((p) => (p.attemptStatus || p.status) && (p.attemptStatus || p.status) !== "NOT_STARTED").length);
    const completed = Number(dashboardInfo?.completedCount ?? participants.filter((p) => (p.attemptStatus || p.status) === "COMPLETED").length);
    $("registeredCount").textContent = String(registered);
    $("startedCount").textContent = String(started);
    $("completedCount").textContent = String(completed);
    $("notStartedCount").textContent = String(Math.max(0, registered - started));
    if (eventInfo?.name) $("eventName").textContent = eventInfo.name;
  }

  function renderControls() {
    const status = eventInfo?.status || dashboardInfo?.event?.status || "UNKNOWN";
    $("eventStatus").textContent = status;
    $("startEventButton").classList.toggle("hidden", status !== "DRAFT");
    $("pauseEventButton").classList.toggle("hidden", status !== "ACTIVE");
    $("resumeEventButton").classList.toggle("hidden", status !== "PAUSED");
    $("endEventButton").classList.toggle("hidden", status !== "ACTIVE" && status !== "PAUSED");
    const canReopen = eventInfo?.canReopen === true || dashboardInfo?.canReopen === true;
    $("reopenEventButton").classList.toggle("hidden", status !== "ENDED" || !canReopen);
    const canReset = dashboardInfo?.canReset ?? eventInfo?.canReset ?? status !== "UNKNOWN";
    $("resetEventButton").classList.toggle("hidden", !canReset || !["DRAFT", "ACTIVE", "PAUSED", "ENDED"].includes(status));
    $("resetButton").classList.toggle("hidden", status !== "DRAFT");
    $("importButton").disabled = status !== "DRAFT";
    $("csvFile").disabled = status !== "DRAFT";
  }

  function addCell(row, value, className = "") {
    const cell = document.createElement("td");
    cell.textContent = value == null || value === "" ? "—" : String(value);
    if (className) cell.className = className;
    row.appendChild(cell);
  }

  function renderParticipants() {
    const rows = $("participantRows");
    rows.replaceChildren();
    for (const p of participants) {
      const row = document.createElement("tr");
      const attemptStatus = p.attemptStatus || p.status;
      const state = attemptStatus === "COMPLETED" ? "COMPLETED"
        : attemptStatus === "IN_PROGRESS" ? "IN PROGRESS" : "NOT STARTED";
      addCell(row, p.fullName);
      addCell(row, `${Number(p.currentLevel || 0)}/${eventInfo?.challengeCount ?? 8}`);
      addCell(row, state);
      addCell(row, p.durationSeconds == null ? "—" : formatDuration(p.durationSeconds));
      rows.appendChild(row);
    }
    if (!participants.length) rows.append(emptyRow(4, "No participants are registered."));
  }

  function renderLeaderboard() {
    const rows = $("leaderboardRows");
    rows.replaceChildren();
    for (const item of leaderboard) {
      const row = document.createElement("tr");
      addCell(row, item.rank, "rank"); addCell(row, item.fullName);
      addCell(row, formatTimestamp(item.completedAt)); addCell(row, formatDuration(item.durationSeconds));
      rows.appendChild(row);
    }
    if (!leaderboard.length) rows.append(emptyRow(4, "No completed missions yet."));
  }

  function emptyRow(span, text) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = span; cell.className = "empty-cell"; cell.textContent = text;
    row.appendChild(cell); return row;
  }

  function formatDuration(seconds) {
    const value = Math.max(0, Number(seconds || 0));
    return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
  }

  function formatTimestamp(value) {
    if (!value) return "—";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
  }

  async function transition(action, confirmation = "") {
    if (confirmation && !window.confirm(confirmation)) return;
    const button = $(`${action}EventButton`);
    if (button) button.disabled = true;
    message("dashboardMessage", "Updating event state…");
    try {
      const data = await request(`/api/admin/event/${action}`, { method: "POST" });
      eventInfo = data.event || eventInfo;
      renderControls();
      await loadReport(false);
      message("dashboardMessage", data.message || `Event ${action} request completed.`, "good");
    } catch (error) { message("dashboardMessage", error.message, "bad"); }
    finally { if (button) button.disabled = false; }
  }

  async function importParticipants(event) {
    event.preventDefault();
    const file = $("csvFile").files[0];
    if (!file) { message("importMessage", "Choose a CSV file first.", "bad"); return; }
    if (!file.name.toLowerCase().endsWith(".csv")) { message("importMessage", "Choose a .csv file.", "bad"); return; }
    const form = new FormData(); form.append("file", file);
    $("importButton").disabled = true;
    message("importMessage", "Importing participant roster…");
    try {
      const result = await request("/api/admin/participants/import", { method: "POST", body: form });
      $("importForm").reset();
      message("importMessage", result.message, "good");
      await loadReport(false);
    } catch (error) { message("importMessage", error.message, "bad"); }
    finally { renderControls(); }
  }

  async function resetParticipants() {
    if (!window.confirm("Reset all participant registrations and attempt records for this event? This cannot be undone.")) return;
    $("resetButton").disabled = true;
    message("importMessage", "Resetting participant roster…");
    try {
      const result = await request("/api/admin/participants/reset", { method: "POST" });
      message("importMessage", result.message, "good");
      await loadReport(false);
    } catch (error) { message("importMessage", error.message, "bad"); }
    finally { renderControls(); }
  }

  document.addEventListener("DOMContentLoaded", () => {
    $("loginForm").addEventListener("submit", login);
    $("logoutButton").addEventListener("click", logout);
    $("openReportButton").addEventListener("click", async () => {
      $("reportSection").classList.remove("hidden");
      await loadReport(true);
      $("reportSection").scrollIntoView({ behavior: "smooth", block: "start" });
    });
    $("importForm").addEventListener("submit", importParticipants);
    $("resetButton").addEventListener("click", resetParticipants);
    for (const action of ["start", "pause", "resume"]) {
      $(`${action}EventButton`).addEventListener("click", () => transition(action));
    }
    $("endEventButton").addEventListener("click", () => transition("end", "Manually end the event now? This immediately blocks participant submissions. Existing progress and results are preserved. You may reopen this manual end later if it was accidental; events ended automatically after everyone finishes remain permanently ended."));
    $("reopenEventButton").addEventListener("click", () => transition("reopen", "Reopen this manually ended event now? It will become ACTIVE immediately so unfinished participants can continue. All existing progress, completed results, and recorded durations will be preserved. The ended interval will not count toward participant timers."));
    $("resetEventButton").addEventListener("click", () => transition("reset", "RESET EVENT returns this event to DRAFT. Registrations, participant identities, and Mission Access IDs will be preserved. All attempts, submissions, recorded answers, completion records, and participant progress will be cleared. Challenge configuration and organiser credentials will be preserved."));
    checkSession();
  });

  window.addEventListener("pagehide", closeStream);
})();
