const http = require("http");
const { randomUUID } = require("crypto");
const db = require("./database/db");
const { createAdminSession, deleteAdminSession } = require("./services/admin-auth");

const EVENT_ID = "last-signal";
const BASE_URL = process.env.TEST_BASE_URL || "http://localhost:3000";
const TEST_PORT = Number(process.env.TEST_PORT || 3000);
let passed = 0;
let failed = 0;
const assert = (condition, message) => {
    console.log(`  ${condition ? "PASS" : "FAIL"}: ${message}`);
    if (condition) passed++; else failed++;
};

async function request(path, options = {}) {
    const response = await fetch(`${BASE_URL}${path}`, {
        ...options,
        headers: { "Content-Type": "application/json", ...options.headers }
    });
    const body = await response.json();
    return { status: response.status, body, cookies: response.headers.getSetCookie ? response.headers.getSetCookie() : [] };
}

function cookie(cookies, name) {
    const value = cookies.find((item) => item.startsWith(`${name}=`));
    return value ? value.split(";")[0] : "";
}

function openSse(path, cookieHeader = "") {
    const events = [];
    let response;
    const req = http.request({ host: "localhost", port: TEST_PORT, path, headers: cookieHeader ? { Cookie: cookieHeader } : {} });
    const ready = new Promise((resolve, reject) => {
        req.on("response", (res) => {
            response = res;
            if (res.statusCode !== 200) return resolve({ status: res.statusCode, close: () => req.destroy(), events });
            let buffer = "";
            let eventName = "message";
            res.setEncoding("utf8");
            res.on("data", (chunk) => {
                buffer += chunk;
                let boundary;
                while ((boundary = buffer.indexOf("\n\n")) >= 0) {
                    const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
                    const data = [];
                    eventName = "message";
                    frame.split("\n").forEach((line) => {
                        if (line.startsWith("event: ")) eventName = line.slice(7);
                        if (line.startsWith("data: ")) data.push(line.slice(6));
                    });
                    if (data.length) events.push({ event: eventName, data: JSON.parse(data.join("\n")) });
                }
            });
            resolve({ status: 200, events, close: () => req.destroy(), response });
        });
        req.on("error", reject);
    });
    req.end();
    return ready;
}

async function waitFor(stream, event, predicate = () => true) {
    for (let i = 0; i < 30; i++) {
        const found = stream.events.find((item) => item.event === event && predicate(item.data));
        if (found) return found;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return null;
}

function register(accessId, name) {
    const participantId = randomUUID(); const epId = randomUUID();
    db.prepare("INSERT INTO participants (id, full_name) VALUES (?, ?)").run(participantId, name);
    db.prepare("INSERT INTO event_participants (id, event_id, participant_id, access_id) VALUES (?, ?, ?, ?)").run(epId, EVENT_ID, participantId, accessId);
}

function reset() {
    db.prepare("DELETE FROM submissions").run(); db.prepare("DELETE FROM attempts").run();
    db.prepare("DELETE FROM event_participants WHERE event_id = ?").run(EVENT_ID);
    db.prepare("DELETE FROM participants WHERE full_name LIKE 'Phase7%'").run();
    db.prepare("DELETE FROM event_state_history WHERE event_id = ?").run(EVENT_ID);
    db.prepare("UPDATE events SET status = 'DRAFT', started_at = NULL, paused_at = NULL, ended_at = NULL WHERE id = ?").run(EVENT_ID);
}

async function run() {
    console.log("\n=== PHASE 7 — SSE ===\n");
    reset(); register("p7one", "Phase7 One"); register("p7two", "Phase7 Two");
    const admin = createAdminSession(); const adminCookie = `tls_admin_session=${admin.sessionToken}`;
    assert((await openSse("/api/admin/events")).status === 401, "Admin SSE requires authentication");
    assert((await openSse("/api/participant/stream")).status === 401, "Participant SSE requires authentication");
    await request("/api/admin/event/start", { method: "POST", headers: { Cookie: adminCookie } });
    const join = await request("/api/participant/join", { method: "POST", body: JSON.stringify({ accessId: "p7one" }) });
    const participantCookie = cookie(join.cookies, "tls_participant_session");
    const participant = await openSse("/api/participant/stream", participantCookie);
    const organiser = await openSse("/api/admin/events", adminCookie);
    const participantSnapshot = await waitFor(participant, "snapshot");
    const organiserSnapshot = await waitFor(organiser, "snapshot");
    assert(participantSnapshot && participantSnapshot.data.event.status === "ACTIVE", "Participant receives initial event state");
    assert(organiserSnapshot && organiserSnapshot.data.dashboard.startedCount === 1, "Organiser receives initial dashboard snapshot");
    assert(!JSON.stringify(organiserSnapshot.data).match(/password|token|accepted_answers/i), "SSE snapshots contain no secrets");
    await request("/api/admin/event/pause", { method: "POST", headers: { Cookie: adminCookie } });
    assert(await waitFor(participant, "event-state", (d) => d.status === "PAUSED"), "PAUSE notification broadcasts");
    await request("/api/admin/event/resume", { method: "POST", headers: { Cookie: adminCookie } });
    assert(await waitFor(participant, "event-state", (d) => d.status === "ACTIVE"), "RESUME notification broadcasts");
    await request("/api/participant/answer", { method: "POST", headers: { Cookie: participantCookie }, body: JSON.stringify({ answer: "HELP" }) });
    assert(await waitFor(organiser, "participants", (d) => d.some((p) => p.fullName === "Phase7 One" && p.currentLevel === 1)), "Participant progress broadcasts");
    await request("/api/admin/event/end", { method: "POST", headers: { Cookie: adminCookie } });
    assert(await waitFor(participant, "event-state", (d) => d.status === "ENDED"), "Manual END notification broadcasts");
    const replacement = await openSse("/api/participant/stream", participantCookie);
    assert(await waitFor(replacement, "snapshot"), "Participant SSE reconnect receives snapshot");
    participant.close(); replacement.close(); organiser.close();

    reset(); register("p7auto", "Phase7 Auto");
    await request("/api/admin/event/start", { method: "POST", headers: { Cookie: adminCookie } });
    const autoJoin = await request("/api/participant/join", { method: "POST", body: JSON.stringify({ accessId: "p7auto" }) });
    const autoCookie = cookie(autoJoin.cookies, "tls_participant_session");
    const autoParticipant = await openSse("/api/participant/stream", autoCookie);
    const autoOrganiser = await openSse("/api/admin/events", adminCookie);
    for (const answer of ["HELP", "A", "S4", "6KHZ", "500OHM", "3000MV", "1.592KOHM", "723HZ"]) {
        await request("/api/participant/answer", { method: "POST", headers: { Cookie: autoCookie }, body: JSON.stringify({ answer }) });
    }
    assert(await waitFor(autoParticipant, "event-state", (d) => d.status === "ENDED"), "Automatic END notification broadcasts");
    assert(await waitFor(autoOrganiser, "leaderboard", (d) => d.length === 1 && d[0].fullName === "Phase7 Auto"), "Leaderboard update broadcasts");
    autoParticipant.close(); autoOrganiser.close();
    deleteAdminSession(admin.sessionToken); reset(); db.close();
    console.log(`\n=== RESULTS: ${passed} passed, ${failed} failed ===`); if (failed) process.exitCode = 1;
}
run().catch((error) => { console.error(error); process.exitCode = 1; db.close(); });
