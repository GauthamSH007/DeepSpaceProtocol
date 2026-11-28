(() => {
  const $ = (id) => document.getElementById(id);
  let participantStream = null;
  let submitting = false;
  let eventLocked = true;
  let totalChallenges = 8;
  let elapsedBase = 0;
  let timerStartedAt = null;
  let timerInterval = null;
  const feedbackTimers = new WeakMap();
  const feedbackVersions = new WeakMap();
  const storyVersions = new WeakMap();
  const storyTimers = new WeakMap();
  const activeTimeouts = new Set();
  let renderedLevel = null;
  let attemptCompleted = false;
  let progressionTimer = null;
  let progressionVersion = 0;
  let participantResetHandling = false;
  const participantResetWarning = "The event has been reset by the organiser. Your previous progress has been cleared. Please log in again when the organiser starts the event.";

  function setOrganiserAccess(visible) {
    if ($("organiserAccess")) $("organiserAccess").classList.toggle("hidden", !visible);
  }

  function cancelProgression() {
    progressionVersion++;
    if (progressionTimer !== null) {
      window.clearTimeout(progressionTimer);
      activeTimeouts.delete(progressionTimer);
      progressionTimer = null;
    }
    submitting = false;
    updateAnswerControls();
  }

  function setMessage(element, message, kind = "", dismissAfter = 0) {
    if (!element) return;
    const previousTimer = feedbackTimers.get(element);
    if (previousTimer) { window.clearTimeout(previousTimer); activeTimeouts.delete(previousTimer); }
    const version = (feedbackVersions.get(element) || 0) + 1;
    feedbackVersions.set(element, version);
    element.textContent = message || "";
    element.className = `feedback ${kind}`.trim();
    if (message && dismissAfter > 0) {
      const displayedMessage = message;
      const timer = window.setTimeout(() => {
        activeTimeouts.delete(timer);
        if (feedbackVersions.get(element) === version) {
          element.textContent = "";
          element.className = "feedback";
        }
      }, dismissAfter);
      activeTimeouts.add(timer);
      feedbackTimers.set(element, timer);
    } else {
      feedbackTimers.delete(element);
    }
  }

  async function api(url, options = {}) {
    const response = await fetch(url, { credentials: "same-origin", ...options });
    let data;
    try { data = await response.json(); } catch (_) { data = {}; }
    if (!response.ok) {
      const error = new Error(data.error || `Request failed (${response.status}).`);
      error.status = response.status;
      error.code = data.code;
      throw error;
    }
    return data;
  }

  function setEventState(event) {
    if (!event) return;
    const status = event.status || "UNKNOWN";
    eventLocked = status !== "ACTIVE";
    if (!eventLocked) {
      if (timerStartedAt === null) timerStartedAt = Date.now();
      if (timerInterval === null) timerInterval = window.setInterval(renderTimer, 1000);
    } else {
      if (timerStartedAt !== null) {
        elapsedBase += Math.floor((Date.now() - timerStartedAt) / 1000);
        timerStartedAt = null;
      }
      if (timerInterval !== null) window.clearInterval(timerInterval);
      timerInterval = null;
    }
    renderTimer();
    if ($("missionStatus")) $("missionStatus").textContent = `● ${status} // MISSION SYSTEM`;
    if ($("eventStateLabel")) $("eventStateLabel").textContent = status;
    updateAnswerControls();
  }

  function updateAnswerControls() {
    const input = $("answer");
    const button = $("submitBtn");
    if (!input || !button) return;
    const disabled = eventLocked || attemptCompleted || submitting || !$("game") || $("game").classList.contains("hidden");
    input.disabled = disabled;
    button.disabled = disabled;
    if (!submitting && eventLocked && !$("game").classList.contains("hidden")) {
      setMessage($("feedback"), `Answers are unavailable while the event is ${($("eventStateLabel").textContent || "inactive").toLowerCase()}.`, "bad");
    }
  }

  function showCompletion(session, story = "") {
    clearChallengeFeedback();
    setOrganiserAccess(false);
    attemptCompleted = true;
    $("join").classList.add("hidden");
    $("game").classList.add("hidden");
    $("done").classList.remove("hidden");
    $("finalStory").textContent = story || "Final transmission restored. The station is back online.";
    $("finalTime").textContent = formatDuration(session.durationSeconds);
  }

  function showSession(session, story = "") {
    setOrganiserAccess(false);
    totalChallenges = Number(session.totalChallenges || totalChallenges);
    attemptCompleted = session.status === "COMPLETED";
    elapsedBase = Number(session.elapsedSeconds ?? session.durationSeconds ?? elapsedBase);
    timerStartedAt = eventLocked ? null : Date.now();
    renderTimer();
    $("join").classList.add("hidden");
    $("done").classList.add("hidden");
    $("game").classList.remove("hidden");
    $("playerLabel").textContent = session.participantName || "ENGINEER";
    if ((attemptCompleted && session.viewLevel === null) || (!attemptCompleted && session.currentLevel >= totalChallenges)) {
      showCompletion(session, story);
      return;
    }
    const challenge = session.challenge;
    if (!challenge) {
      setMessage($("feedback"), "The current challenge is unavailable. Contact Mission Control.", "bad");
      return;
    }
    if (renderedLevel !== challenge.sequenceNumber || !story) clearChallengeFeedback();
    renderedLevel = challenge.sequenceNumber;
    $("levelLabel").textContent = `LEVEL ${String(challenge.sequenceNumber).padStart(2, "0")} / ${String(totalChallenges).padStart(2, "0")}`;
    $("question").textContent = repairEncoding(`${challenge.title}\n\n${challenge.prompt}`);
    $("bar").style.width = `${Math.min(100, (session.currentLevel / totalChallenges) * 100)}%`;
    $("storyLine").textContent = repairEncoding(story);
    $("storyLine").classList.toggle("visible", Boolean(story));
    setMessage($("feedback"), story ? "Correct. System restored; next challenge unlocked." : "", story ? "good" : "", story ? 5000 : 0);
    if (story) {
      const storyVersion = (storyVersions.get($("storyLine")) || 0) + 1;
      storyVersions.set($("storyLine"), storyVersion);
      const priorStoryTimer = storyTimers.get($("storyLine"));
      if (priorStoryTimer) { window.clearTimeout(priorStoryTimer); activeTimeouts.delete(priorStoryTimer); }
      const storyTimer = window.setTimeout(() => {
        activeTimeouts.delete(storyTimer);
        if (storyVersions.get($("storyLine")) === storyVersion) {
          $("storyLine").textContent = "";
          $("storyLine").classList.remove("visible");
        }
      }, 5000);
      storyTimers.set($("storyLine"), storyTimer);
    }
    updateAnswerControls();
  }

  function clearChallengeFeedback() {
    setMessage($("feedback"), "");
    storyVersions.set($("storyLine"), (storyVersions.get($("storyLine")) || 0) + 1);
    const storyTimer = storyTimers.get($("storyLine"));
    if (storyTimer) { window.clearTimeout(storyTimer); activeTimeouts.delete(storyTimer); storyTimers.delete($("storyLine")); }
    $("storyLine").textContent = "";
    $("storyLine").classList.remove("visible");
  }

  function showResetNotice(message) {
    cancelProgression();
    if (participantStream) participantStream.close();
    participantStream = null;
    if (timerInterval !== null) window.clearInterval(timerInterval);
    timerInterval = null;
    timerStartedAt = null;
    eventLocked = true;
    attemptCompleted = false;
    renderedLevel = null;
    $("game").classList.add("hidden");
    $("done").classList.add("hidden");
    $("join").classList.remove("hidden");
    setOrganiserAccess(true);
    $("playerId").value = "";
    $("answer").value = "";
    clearChallengeFeedback();
    setMessage($("joinMsg"), message, "bad");
    window.history.replaceState({ participant: false }, "", window.location.pathname);
  }

  async function handleParticipantReset() {
    if (participantResetHandling) return;
    participantResetHandling = true;
    window.alert(participantResetWarning);
    try { await api("/api/participant/logout", { method: "POST" }); } catch (_) { /* The server already invalidated the attempt token. */ }
    showResetNotice("Your registration and Mission Access ID remain available. Log in again after the organiser starts the event.");
  }

  function levelFromLocation() {
    const match = window.location.hash.match(/^#level-(\d+)$/);
    return match ? Number(match[1]) : null;
  }

  function writeLevelHistory(level, action) {
    if (!level || !["push", "replace"].includes(action)) return;
    if (action === "push" && window.location.hash === `#level-${level}`) return;
    window.history[`${action}State`]({ participant: true, level }, "", `${window.location.pathname}#level-${level}`);
  }

  async function refreshSession(story = "", requestedLevel = null, historyAction = "replace") {
    const query = requestedLevel === null ? "" : `?level=${encodeURIComponent(requestedLevel)}`;
    const session = await api(`/api/participant/session${query}`);
    const eventInfo = await api("/api/participant/events");
    setEventState(eventInfo.event);
    showSession(session, story);
    if (session.status === "COMPLETED" && session.viewLevel === null) {
      if (historyAction !== "none") window.history[`${historyAction}State`]({ participant: true, complete: true }, "", `${window.location.pathname}#complete`);
    } else if (session.viewLevel !== null) {
      const requestedInUrl = levelFromLocation();
      if (historyAction !== "none" || requestedInUrl !== session.viewLevel) {
        writeLevelHistory(session.viewLevel, historyAction === "push" ? "push" : "replace");
      }
    }
    connectParticipantStream();
  }

  function connectParticipantStream() {
    if (participantStream && participantStream.readyState !== EventSource.CLOSED) return;
    if ($("connectionState")) $("connectionState").textContent = "CONNECTING…";
    participantStream = new EventSource("/api/participant/stream");
    participantStream.addEventListener("snapshot", (event) => {
      try {
        const data = JSON.parse(event.data);
        setEventState(data.event);
        if (!submitting) {
          refreshSession("", levelFromLocation(), "none").catch(() => {});
        }
      } catch (_) { setMessage($("feedback"), "Received an invalid mission update.", "bad", 4000); }
    });
    participantStream.addEventListener("event-state", (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.action === "RESET") {
          handleParticipantReset();
          return;
        }
        setEventState(data.event);
        showNotice(data.message || `Event status: ${data.status}`, data.status);
        if (!submitting) {
          refreshSession("", levelFromLocation(), "none").catch(() => {});
        }
      } catch (_) { /* Ignore malformed transient updates. */ }
    });
    participantStream.addEventListener("error", () => {
      if (participantResetHandling) return;
      api("/api/participant/session").catch((error) => {
        if (error.code === "PARTICIPANT_SESSION_RESET") handleParticipantReset();
      });
    });
    participantStream.onopen = () => {
      if ($("connectionState")) $("connectionState").textContent = "LIVE UPDATES CONNECTED";
    };
    participantStream.onerror = () => {
      if ($("connectionState")) $("connectionState").textContent = "RECONNECTING…";
    };
  }

  function showNotice(message, status) {
    const notice = document.createElement("div");
    notice.className = `realtime-notice ${String(status || "").toLowerCase()}`;
    notice.setAttribute("role", "status");
    notice.textContent = message;
    document.body.appendChild(notice);
    window.setTimeout(() => notice.remove(), 6000);
  }

  function formatDuration(seconds) {
    const value = Math.floor(Math.max(0, Number(seconds) || 0));
    const hours = Math.floor(value / 3600);
    const minutes = Math.floor((value % 3600) / 60);
    const remainder = value % 60;
    return [hours, minutes, remainder].map((part) => String(part).padStart(2, "0")).join(":");
  }

  function renderTimer() {
    const timer = $("timer");
    if (!timer) return;
    const current = elapsedBase + (timerStartedAt === null ? 0 : Math.floor((Date.now() - timerStartedAt) / 1000));
    timer.textContent = formatDuration(current);
  }

  function repairEncoding(value) {
    return String(value || "")
      .replace(/Â·/g, "·").replace(/Â±/g, "±").replace(/Ã—/g, "×")
      .replace(/Î¼/g, "μ").replace(/Ï€/g, "π").replace(/Î©/g, "Ω")
      .replace(/â€”/g, "—").replace(/â€“/g, "–").replace(/â†—/g, "↗")
      .replace(/â—/g, "●").replace(/â€™/g, "’").replace(/BÌ…/g, "B̅");
  }

  async function join(event) {
    event.preventDefault();
    const button = $("startBtn");
    button.disabled = true;
    setMessage($("joinMsg"), "Contacting Mission Control…");
    try {
      await api("/api/participant/join", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accessId: $("playerId").value.trim() })
      });
      await refreshSession("", null, "replace");
      setMessage($("joinMsg"), "");
    } catch (error) {
      setMessage($("joinMsg"), error.message, "bad");
    } finally {
      button.disabled = false;
    }
  }

  async function submitAnswer(event) {
    event.preventDefault();
    if (submitting || eventLocked) return;
    const answer = $("answer").value.trim();
    if (!answer) {
      setMessage($("feedback"), "Please enter your answer.", "bad", 4000);
      $("answer").focus();
      return;
    }
    submitting = true;
    updateAnswerControls();
    setMessage($("feedback"), "Transmitting answer…");
    let progressionScheduled = false;
    try {
      const result = await api("/api/participant/answer", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answer })
      });
      if (!result.correct) {
        setMessage($("feedback"), result.message || "Incorrect answer. Please try again.", "bad", 4000);
        $("answer").select();
        return;
      }
      $("answer").value = "";
      clearChallengeFeedback();
      setMessage($("feedback"), "Correct. System restored; next challenge unlocked.", "good", 0);
      $("storyLine").textContent = repairEncoding(result.story || "");
      $("storyLine").classList.toggle("visible", Boolean(result.story));
      const transitionVersion = ++progressionVersion;
      progressionScheduled = true;
      progressionTimer = window.setTimeout(async () => {
        activeTimeouts.delete(progressionTimer);
        progressionTimer = null;
        if (progressionVersion !== transitionVersion) return;
        try {
          if (result.completed) {
            window.history.pushState({ participant: true, complete: true }, "", `${window.location.pathname}#complete`);
            await refreshSession(result.story || "", null, "none");
          } else {
            writeLevelHistory(result.currentLevel + 1, "push");
            await refreshSession("", result.currentLevel + 1, "none");
          }
        } catch (error) {
          setMessage($("feedback"), error.message || "Unable to load the next challenge.", "bad", 5000);
        } finally {
          if (progressionVersion === transitionVersion) {
            submitting = false;
            updateAnswerControls();
          }
        }
      }, 1500);
      activeTimeouts.add(progressionTimer);
    } catch (error) {
      if (error.code === "PARTICIPANT_SESSION_RESET") handleParticipantReset();
      else setMessage($("feedback"), error.message || "Unable to submit your answer. Your progress is saved; try again.", "bad", 5000);
    } finally {
      if (!progressionScheduled) {
        submitting = false;
        updateAnswerControls();
      }
    }
  }

  document.addEventListener("DOMContentLoaded", async () => {
    $("joinForm").addEventListener("submit", join);
    $("answerForm").addEventListener("submit", submitAnswer);
    $("participantLogout").addEventListener("click", async () => {
      const button = $("participantLogout");
      button.disabled = true;
      try {
        await api("/api/participant/logout", { method: "POST" });
        if (participantStream) participantStream.close();
        participantStream = null;
        if (timerInterval !== null) window.clearInterval(timerInterval);
        timerInterval = null; timerStartedAt = null; elapsedBase = 0;
        cancelProgression();
        clearChallengeFeedback();
        attemptCompleted = false; renderedLevel = null;
        $("done").classList.add("hidden");
        $("game").classList.add("hidden");
        $("join").classList.remove("hidden");
        $("playerId").value = "";
        setOrganiserAccess(true);
        setMessage($("joinMsg"), "Logged out. Your recorded result is preserved.", "good", 5000);
        window.history.replaceState({ participant: false }, "", window.location.pathname);
      } catch (error) {
        $("finalStory").textContent = error.message || "Unable to log out. Please try again.";
      } finally { button.disabled = false; }
    });
    window.addEventListener("popstate", async () => {
      cancelProgression();
      const requestedLevel = levelFromLocation();
      try {
        await refreshSession("", requestedLevel, "none");
      } catch (error) {
        if (error.code === "PARTICIPANT_SESSION_RESET") {
          handleParticipantReset();
        } else if (error.status === 401) {
          showResetNotice("Your previous mission session is no longer active. Enter your Mission Access ID when registration is available.");
        } else {
          setMessage($("feedback"), error.message || "Unable to restore this challenge right now.", "bad", 5000);
        }
      }
    });
    try {
      await refreshSession("", levelFromLocation(), "replace");
    } catch (error) {
      if (error.code === "PARTICIPANT_SESSION_RESET") handleParticipantReset();
      else if (!/active mission session/i.test(error.message)) setMessage($("joinMsg"), error.message, "bad");
    }
  });

  window.addEventListener("pagehide", () => {
    if (participantStream) participantStream.close();
    if (timerInterval !== null) window.clearInterval(timerInterval);
    for (const timeout of activeTimeouts) window.clearTimeout(timeout);
    activeTimeouts.clear();
    progressionTimer = null;
  });
})();
