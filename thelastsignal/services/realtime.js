const db = require("../database/db");

const EVENT_ID = "last-signal";
const participantClients = new Map();
const adminClients = new Map();
const HEARTBEAT_MS = 25000;

function write(res, event, data) {
    if (!res.writableEnded) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    }
}

function openStream(req, res, clients, key, initialEvent, initialData) {
    const existing = clients.get(key);
    if (existing && !existing.res.writableEnded) {
        existing.res.end();
    }

    res.status(200);
    res.set({
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no"
    });
    res.flushHeaders();
    write(res, initialEvent, initialData);

    const heartbeat = setInterval(() => write(res, "heartbeat", { at: new Date().toISOString() }), HEARTBEAT_MS);
    heartbeat.unref();
    const client = { res, heartbeat };
    clients.set(key, client);

    const cleanup = () => {
        clearInterval(heartbeat);
        if (clients.get(key) === client) clients.delete(key);
    };
    req.on("close", cleanup);
}

function eventSnapshot() {
    const event = db.prepare(`SELECT id, name, status FROM events WHERE id = ?`).get(EVENT_ID);
    return event ? { id: event.id, name: event.name, status: event.status } : null;
}

function dashboardSnapshot() {
    const event = eventSnapshot();
    const latestHistory = db.prepare(`
        SELECT action, actor_type FROM event_state_history
        WHERE event_id = ? ORDER BY id DESC LIMIT 1
    `).get(EVENT_ID);
    const canReopen = Boolean(event && event.status === "ENDED" && latestHistory
        && latestHistory.action === "END" && latestHistory.actor_type === "ADMIN");
    const registeredCount = db.prepare(`SELECT count(*) AS n FROM event_participants WHERE event_id = ?`).get(EVENT_ID).n;
    const lifecycle = db.prepare(`SELECT started_at, paused_at, ended_at, winner_event_participant_id
        FROM events WHERE id = ?`).get(EVENT_ID);
    const canReset = Boolean(event && !(event.status === "DRAFT"
        && !lifecycle.started_at && !lifecycle.paused_at && !lifecycle.ended_at
        && !lifecycle.winner_event_participant_id && latestHistory?.action === "RESET"));
    const startedCount = db.prepare(`
        SELECT count(*) AS n FROM attempts a
        JOIN event_participants ep ON ep.id = a.event_participant_id
        WHERE ep.event_id = ?
    `).get(EVENT_ID).n;
    const completedCount = db.prepare(`
        SELECT count(*) AS n FROM attempts a
        JOIN event_participants ep ON ep.id = a.event_participant_id
        WHERE ep.event_id = ? AND a.status = 'COMPLETED'
    `).get(EVENT_ID).n;
    return {
        event,
        canReopen,
        canReset,
        registeredCount,
        startedCount,
        completedCount,
        progress: registeredCount ? Math.round((completedCount / registeredCount) * 100) : 0
    };
}

function participantsSnapshot() {
    return db.prepare(`
        SELECT p.full_name, a.current_level, a.status, a.completed_at, a.duration_seconds
        FROM event_participants ep
        JOIN participants p ON p.id = ep.participant_id
        LEFT JOIN attempts a ON a.event_participant_id = ep.id
        WHERE ep.event_id = ?
        ORDER BY p.full_name
    `).all(EVENT_ID).map((participant) => ({
        fullName: participant.full_name,
        currentLevel: participant.current_level || 0,
        status: participant.status || "NOT_STARTED",
        completedAt: participant.completed_at,
        durationSeconds: participant.duration_seconds
    }));
}

function leaderboardSnapshot() {
    return db.prepare(`
        SELECT p.full_name, a.completed_at, a.duration_seconds
        FROM attempts a
        JOIN event_participants ep ON ep.id = a.event_participant_id
        JOIN participants p ON p.id = ep.participant_id
        WHERE ep.event_id = ? AND a.status = 'COMPLETED' AND a.duration_seconds IS NOT NULL
        ORDER BY a.duration_seconds ASC, a.completed_at ASC
    `).all(EVENT_ID).map((entry, index) => ({
        rank: index + 1,
        fullName: entry.full_name,
        completedAt: entry.completed_at,
        durationSeconds: entry.duration_seconds
    }));
}

function participantSnapshot(attempt) {
    return {
        event: eventSnapshot(),
        attempt: {
            currentLevel: attempt.current_level,
            status: attempt.status,
            completedAt: attempt.completed_at,
            durationSeconds: attempt.duration_seconds
        }
    };
}

function connectParticipant(req, res, attempt) {
    openStream(req, res, participantClients, attempt.id, "snapshot", participantSnapshot(attempt));
}

function connectAdmin(req, res, connectionKey) {
    openStream(req, res, adminClients, connectionKey, "snapshot", {
        dashboard: dashboardSnapshot(),
        participants: participantsSnapshot(),
        leaderboard: leaderboardSnapshot()
    });
}

function broadcast(clients, event, data) {
    for (const client of clients.values()) write(client.res, event, data);
}

function eventMessage(status) {
    const messages = {
        PAUSED: "Session paused. Please wait for the organiser to resume.",
        ACTIVE: "Session resumed. You may continue your mission.",
        ENDED: "Session ended. The organiser has closed the session."
    };
    return messages[status] || "Event state updated.";
}

function broadcastEventState(status, message = null, action = null) {
    const update = { event: eventSnapshot(), status, message: message || eventMessage(status) };
    if (action) update.action = action;
    broadcast(participantClients, "event-state", update);
    broadcast(adminClients, "event-state", update);
    broadcastDashboard();
}

function broadcastDashboard() {
    broadcast(adminClients, "dashboard", dashboardSnapshot());
    broadcast(adminClients, "participants", participantsSnapshot());
    broadcast(adminClients, "leaderboard", leaderboardSnapshot());
}

function broadcastParticipantProgress() {
    broadcastDashboard();
}

function clientCounts() {
    return { participants: participantClients.size, organisers: adminClients.size };
}

module.exports = {
    connectParticipant,
    connectAdmin,
    broadcastEventState,
    broadcastParticipantProgress,
    broadcastDashboard,
    clientCounts
};
