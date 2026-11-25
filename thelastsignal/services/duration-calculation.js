const db = require("../database/db");

/**
 * Calculate a participant's active mission duration, excluding time
 * during which the event was PAUSED.
 *
 * All timestamps are server-recorded. Client-supplied times are never used.
 *
 * @param {string} eventId - The event ID.
 * @param {string} startedAt - ISO timestamp when the participant's attempt started.
 * @param {string} completedAt - ISO timestamp when the participant completed (or null/undefined if still in progress).
 * @returns {number|null} Duration in seconds, or null if not completed.
 */
function calculatePauseAwareDuration(eventId, startedAt, completedAt) {
    if (!startedAt || !completedAt) {
        return null;
    }

    const startMs = new Date(startedAt).getTime();
    const endMs = new Date(completedAt).getTime();

    if (endMs <= startMs) {
        return 0;
    }

    // Total elapsed time in milliseconds
    const totalElapsedMs = endMs - startMs;

    // Get all state history events that overlap with the participant's active window.
    // We need events from just before startedAt to completedAt so we can detect
    // pauses that started before the participant began but resumed after they began.
    const history = db.prepare(`
        SELECT action, created_at
        FROM event_state_history
        WHERE event_id = ?
        AND created_at <= ?
        ORDER BY created_at ASC, id ASC
    `).all(eventId, completedAt);

    let pausedMs = 0;
    let pauseStartMs = null;

    // Track whether the event was already paused when the participant started.
    // Scan history up to startedAt to find the initial state.
    let stateAtStart = "ACTIVE"; // default: if no history, event was always ACTIVE
    for (const record of history) {
        if (new Date(record.created_at).getTime() <= startMs) {
            if (record.action === "PAUSE") {
                stateAtStart = "PAUSED";
                // Clamp pause start to the attempt start time — we only charge
                // paused time that overlaps with the participant's attempt window.
                pauseStartMs = Math.max(new Date(record.created_at).getTime(), startMs);
            } else if (record.action === "RESUME") {
                stateAtStart = "ACTIVE";
                pauseStartMs = null;
            } else if (record.action === "START") {
                stateAtStart = "ACTIVE";
                pauseStartMs = null;
            } else if (record.action === "END") {
                stateAtStart = "ENDED";
                pauseStartMs = null;
            }
        } else {
            break;
        }
    }

    // If the event was already paused when the participant started, the pause
    // began before startedAt. We don't charge the participant for time before
    // their attempt began, but we DO need to account for the pause ending.
    // The pauseStartMs is already set to the PAUSE timestamp (before startedAt).

    // Process events that fall within the participant's window (startedAt to completedAt)
    for (const record of history) {
        const recordMs = new Date(record.created_at).getTime();

        // Skip events at or before startedAt (already used to establish initial state)
        if (recordMs <= startMs) continue;

        // Stop at completedAt
        if (recordMs >= endMs) break;

        if (record.action === "PAUSE") {
            pauseStartMs = recordMs;
        } else if (record.action === "RESUME") {
            if (pauseStartMs !== null) {
                pausedMs += recordMs - pauseStartMs;
                pauseStartMs = null;
            }
        } else if (record.action === "END") {
            // Event ended during the participant's window.
            // The participant completed before END (otherwise they couldn't have completed),
            // so we stop counting at completedAt. Don't add END pause time.
            break;
        }
    }

    // If there's an unclosed pause at completedAt (shouldn't happen because
    // answers are rejected during PAUSE, but handle defensively):
    if (pauseStartMs !== null && pauseStartMs < endMs) {
        pausedMs += endMs - pauseStartMs;
    }

    const durationMs = totalElapsedMs - pausedMs;
    const durationSeconds = Math.max(0, Math.floor(durationMs / 1000));

    return durationSeconds;
}

module.exports = {
    calculatePauseAwareDuration
};
