

const SHEET_PARTICIPANTS = "Participants";
const SHEET_RESULTS = "Results";
const SHEET_SESSIONS = "Sessions";

const CHALLENGES = [
  {
    prompt: "A distress transmission has been intercepted as a sequence of numbers:\n\n8 - 5 - 12 - 16\n\nThe station's emergency decoder uses the following code: A = 1, B = 2, C = 3 ... Z = 26.\n\nDecode the hidden message.",
    accepted: ["HELP"],
    story: "DISTRESS MESSAGE DECODED. The station's emergency protocol has been identified. Access to the internal systems is now possible."
  },
  {
    prompt: "The station's emergency access circuit activates according to this Boolean expression:\n\nY = (A · B) + (A · B̅)\n\nSimplify the expression to determine the final output equation.",
    accepted: ["A", "Y=A"],
    story: "ACCESS CIRCUIT RESTORED. The main control interface has accepted your logic configuration."
  },
  {
    prompt: "The pressure monitoring system has reported inconsistent readings.\n\nReference voltage: 5.00 V\nPermitted deviation: ±0.10 V\n\nSensor readings:\nS1 = 4.96 V\nS2 = 5.03 V\nS3 = 4.91 V\nS4 = 4.62 V\n\nIdentify the sensor that has exceeded the permitted tolerance.",
    accepted: ["S4", "SENSOR4", "4"],
    story: "FAULTY SENSOR IDENTIFIED. The monitoring system has isolated the abnormal reading. Station diagnostics are operational again."
  },
  {
    prompt: "The communication receiver is trying to recover a signal containing frequency components up to 3 kHz.\n\nIts current sampling rate is 4 kHz.\n\nUsing the Nyquist criterion, determine the minimum theoretical sampling frequency required. Is the current sampling rate sufficient?",
    accepted: ["6KHZ", "6000HZ", "6000", "6", "NO6KHZ", "NO6000HZ", "NOT6KHZ", "NOT6000HZ"],
    story: "SIGNAL PARAMETERS RESTORED. The receiver's sampling configuration has been identified. The communication channel is ready for power recovery."
  },
  {
    prompt: "The station's emergency indicator is offline.\n\nAvailable supply voltage = 12 V\nLED forward voltage = 2 V\nRequired LED current = 20 mA\n\nCalculate the series resistor required to operate the indicator. Give your answer in ohms.",
    accepted: ["500", "500OHM", "500OHMS", "0.5KOHM"],
    story: "EMERGENCY POWER RESTORED. The indicator circuit has been configured with the correct resistance. The final communication unit is accessible."
  },
  {
    prompt: "The final communication unit uses an RC low-pass filter.\n\nResistance = 2.2 kΩ\nCapacitance = 0.1 μF\n\nUsing fc = 1 / (2πRC), calculate the cutoff frequency in Hz. Round your answer to the nearest whole number.",
    accepted: ["723", "723HZ", "0.723KHZ", "723.43", "723.43HZ"],
    story: "FINAL TRANSMISSION RESTORED. All six systems are operational. The last signal has been recovered. MISSION COMPLETE."
  }
];

function doGet() {
  return HtmlService.createHtmlOutputFromFile("Index")
    .setTitle("THE LAST SIGNAL | Deep Space Protocol")
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
}

function setupSheets() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  ensureSheet_(ss, SHEET_PARTICIPANTS,
    ["Player ID", "Participant Name", "Email"]);

  ensureSheet_(ss, SHEET_RESULTS,
    ["Player ID", "Participant Name", "Score", "Duration (seconds)", "Start Time", "Finish Time", "Status"]);

  ensureSheet_(ss, SHEET_SESSIONS,
    ["Token", "Player ID", "Participant Name", "Start Time", "Current Level", "Answers", "Completed"]);

  return "Sheets are ready. Add registered participants to the Participants tab.";
}

function ensureSheet_(ss, name, headers) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) sh.appendRow(headers);
  return sh;
}

function startMission(playerId) {
  playerId = String(playerId || "").trim().toUpperCase();

  if (!playerId) throw new Error("Enter your Player ID.");

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const participants = ss.getSheetByName(SHEET_PARTICIPANTS);

  if (!participants || participants.getLastRow() < 2) {
    throw new Error("The participant list has not been set up yet.");
  }

  const rows = participants.getDataRange().getValues();
  let participant = null;

  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).trim().toUpperCase() === playerId) {
      participant = {
        id: playerId,
        name: String(rows[i][1] || playerId)
      };
      break;
    }
  }

  if (!participant) {
    throw new Error("Player ID not found. Please check the ID shared by the organisers.");
  }

  const results = ss.getSheetByName(SHEET_RESULTS);

  if (results.getLastRow() > 1) {
    const completed = results.getRange(2, 1, results.getLastRow() - 1, 1)
      .getValues()
      .flat()
      .some(v => String(v).trim().toUpperCase() === playerId);

    if (completed) {
      throw new Error("A completed attempt is already recorded for this Player ID.");
    }
  }

  const sessions = ss.getSheetByName(SHEET_SESSIONS);

  if (sessions.getLastRow() > 1) {
    const active = sessions.getDataRange().getValues().slice(1)
      .some(r =>
        String(r[1]).trim().toUpperCase() === playerId &&
        !isTrue_(r[6])
      );

    if (active) {
      throw new Error("A mission is already in progress for this Player ID. Contact the organisers if you need help.");
    }
  }

  const token = Utilities.getUuid();
  const now = new Date();

  sessions.appendRow([
    token,
    participant.id,
    participant.name,
    now,
    0,
    JSON.stringify([]),
    false
  ]);

  return {
    token: token,
    name: participant.name,
    playerId: participant.id,
    startedAt: now.toISOString()
  };
}

function submitLevel(token, levelIndex, answer) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);

  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sh = ss.getSheetByName(SHEET_SESSIONS);

    if (!sh || sh.getLastRow() < 2) {
      throw new Error("Mission session not found.");
    }

    const rows = sh.getDataRange().getValues();
    let rowNum = -1;
    let row = null;

    for (let i = 1; i < rows.length; i++) {
      if (String(rows[i][0]) === String(token)) {
        rowNum = i + 1;
        row = rows[i];
        break;
      }
    }

    if (rowNum < 0) {
      throw new Error("Mission session not found. Please contact the organisers.");
    }

    if (isTrue_(row[6])) {
      throw new Error("This mission has already been completed.");
    }

    const current = Number(row[4]);

    if (
      Number(levelIndex) !== current ||
      current < 0 ||
      current >= CHALLENGES.length
    ) {
      throw new Error("This level is out of sequence. Please refresh the game.");
    }

    const idx = current;
    const normalized = normalize_(answer);

    const correct = CHALLENGES[idx].accepted
      .map(normalize_)
      .includes(normalized);

    if (!correct) {
      return {
        correct: false,
        message: "Access denied. Recheck the information and try again."
      };
    }

    const answers = JSON.parse(row[5] || "[]");
    answers.push(String(answer));

    const next = current + 1;

    sh.getRange(rowNum, 5).setValue(next);
    sh.getRange(rowNum, 6).setValue(JSON.stringify(answers));

    if (next === CHALLENGES.length) {
      const started = new Date(row[3]);
      const finished = new Date();

      const duration = Math.max(
        0,
        Math.round((finished.getTime() - started.getTime()) / 1000)
      );

      const results = ss.getSheetByName(SHEET_RESULTS);

      results.appendRow([
        row[1],
        row[2],
        CHALLENGES.length,
        duration,
        started,
        finished,
        "Completed"
      ]);

      sh.getRange(rowNum, 7).setValue(true);

      return {
        correct: true,
        completed: true,
        duration: duration,
        story: CHALLENGES[idx].story
      };
    }

    return {
      correct: true,
      completed: false,
      nextLevel: next,
      story: CHALLENGES[idx].story
    };

  } finally {
    lock.releaseLock();
  }
}

function getAdminReport(pin) {
  const expected = PropertiesService.getScriptProperties()
    .getProperty("ADMIN_PIN");

  if (!expected) {
    throw new Error("Admin PIN is not configured. Set ADMIN_PIN in Project Settings → Script Properties.");
  }

  if (String(pin) !== String(expected)) {
    throw new Error("Incorrect organiser PIN.");
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();

  const participants = ss.getSheetByName(SHEET_PARTICIPANTS);
  const results = ss.getSheetByName(SHEET_RESULTS);
  const sessions = ss.getSheetByName(SHEET_SESSIONS);

  const registeredRows = participants && participants.getLastRow() > 1
    ? participants.getDataRange().getValues().slice(1) : [];

  const completedRows = results && results.getLastRow() > 1
    ? results.getDataRange().getValues().slice(1) : [];

  const activeRows = sessions && sessions.getLastRow() > 1
    ? sessions.getDataRange().getValues().slice(1) : [];

  const resultById = {};

  completedRows.forEach(r => {
    resultById[String(r[0]).trim().toUpperCase()] = r;
  });

  const activeById = {};

  activeRows.forEach(r => {
    if (!isTrue_(r[6])) {
      activeById[String(r[1]).trim().toUpperCase()] = Number(r[4]);
    }
  });

  const report = registeredRows.map(r => {
    const id = String(r[0] || "").trim().toUpperCase();
    const result = resultById[id];

    return {
      id: id,
      name: String(r[1] || ""),
      status: result
        ? "Completed"
        : (activeById[id] !== undefined
          ? "In progress – Level " + (activeById[id] + 1)
          : "Not started"),
      score: result ? Number(result[2]) : 0,
      duration: result ? Number(result[3]) : null,
      start: result ? rDate_(result[4]) : "",
      finish: result ? rDate_(result[5]) : ""
    };
  });

  const completed = report
    .filter(p => p.status === "Completed")
    .sort((a, b) =>
      b.score - a.score ||
      a.duration - b.duration ||
      a.name.localeCompare(b.name)
    );

  completed.forEach((p, i) => p.rank = i + 1);

  const incomplete = report
    .filter(p => p.status !== "Completed")
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    registered: registeredRows.length,
    completed: completed.length,
    participants: completed.concat(incomplete)
  };
}

function isTrue_(value) {
  return value === true || String(value).toLowerCase() === "true";
}

function rDate_(value) {
  return value instanceof Date ? value.toISOString() : String(value || "");
}

function normalize_(value) {
  return String(value || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9.]/g, "");
}
