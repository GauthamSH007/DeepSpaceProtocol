const db = require("../database/db");

// SQLite CURRENT_TIMESTAMP values are UTC but have no timezone suffix.
// JavaScript otherwise interprets these strings as local time, which can add
// the host's timezone offset when they are compared with ISO timestamps.
function timestampMilliseconds(value) {
    if (typeof value !== "string") return NaN;
    const sqliteUtc = value.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/);
    const normalized = sqliteUtc ? `${sqliteUtc[1]}T${sqliteUtc[2]}Z` : value;
    return Date.parse(normalized);
}

/**
 * Calculate server-authoritative active time, excluding paused and ended
 * intervals. A RESUME or REOPEN closes the most recent inactive interval.
 */
function calculatePauseAwareDuration(eventId, startedAt, completedAt) {
    if (!startedAt || !completedAt) return null;

    const startMs = timestampMilliseconds(startedAt);
    const endMs = timestampMilliseconds(completedAt);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
    if (endMs <= startMs) return 0;

    const history = db.prepare(`
        SELECT action, created_at
        FROM event_state_history
        WHERE event_id = ?
        AND julianday(created_at) <= julianday(?)
        ORDER BY julianday(created_at) ASC, id ASC
    `).all(eventId, completedAt);

    // Establish the event state at the participant's start. If their attempt
    // begins while paused/ended, that inactive interval starts at their own
    // start time, so time before joining is never subtracted or charged.
    let stateAtStart = "ACTIVE";
    for (const record of history) {
        const at = timestampMilliseconds(record.created_at);
        if (at > startMs) break;
        if (record.action === "PAUSE" || record.action === "END") stateAtStart = record.action;
        else if (record.action === "START" || record.action === "RESUME" || record.action === "REOPEN") stateAtStart = "ACTIVE";
    }

    let inactiveStartMs = stateAtStart === "ACTIVE" ? null : startMs;
    let inactiveMs = 0;

    for (const record of history) {
        const at = timestampMilliseconds(record.created_at);
        if (at <= startMs) continue;
        if (at >= endMs) break;

        if ((record.action === "PAUSE" || record.action === "END") && inactiveStartMs === null) {
            inactiveStartMs = at;
        } else if ((record.action === "RESUME" || record.action === "REOPEN") && inactiveStartMs !== null) {
            inactiveMs += Math.max(0, at - inactiveStartMs);
            inactiveStartMs = null;
        }
    }

    // A timer read can happen while the event is paused/ended. Freeze its
    // server-calculated value by excluding the open interval through now.
    if (inactiveStartMs !== null) inactiveMs += Math.max(0, endMs - inactiveStartMs);

    return Math.max(0, Math.floor((endMs - startMs - inactiveMs) / 1000));
}

module.exports = { calculatePauseAwareDuration };
