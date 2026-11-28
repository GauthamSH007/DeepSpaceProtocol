const express = require("express");
const router = express.Router();
const { randomUUID } = require("crypto");
const db = require("../database/db");

const {
    EVENT_ID,
    TOTAL_CHALLENGES,
    normalizeAnswer,
    isAnswerCorrect,
    generateSessionToken,
    hashToken,
    getParticipantToken,
    setParticipantCookie,
    clearParticipantCookie,
    validateParticipantToken
} = require("../services/answer-validation");

const { calculatePauseAwareDuration } = require("../services/duration-calculation");
const realtime = require("../services/realtime");
const RESET_SESSION_ERROR = "The event has been reset by the organiser. Your previous progress has been cleared. Please log in again when the organiser starts the event.";

function rejectParticipantSession(req, res, fallbackMessage) {
    const token = getParticipantToken(req);
    const wasReset = Boolean(token && db.prepare(`
        SELECT 1 FROM event_state_history WHERE event_id = ? AND action = 'RESET' LIMIT 1
    `).get(EVENT_ID));
    if (wasReset) {
        return res.status(401).json({ code: "PARTICIPANT_SESSION_RESET", error: RESET_SESSION_ERROR });
    }
    return res.status(401).json({ error: fallbackMessage });
}

// POST /api/participant/logout
// Invalidate only this session token. The attempt and its recorded result remain intact.
router.post("/logout", (req, res) => {
    const token = getParticipantToken(req);
    const attempt = validateParticipantToken(token);
    if (attempt) {
        db.prepare(`
            UPDATE attempts
            SET session_token_hash = NULL, last_seen_at = CURRENT_TIMESTAMP
            WHERE id = ? AND session_token_hash = ?
        `).run(attempt.id, hashToken(token));
    }
    clearParticipantCookie(res);
    return res.json({ success: true, message: "Logged out. Your recorded result is preserved." });
});

// POST /api/participant/join
// Validate Mission Access ID, create or resume an attempt, set session cookie.
router.post("/join", (req, res) => {
    const { accessId } = req.body || {};

    if (typeof accessId !== "string" || accessId.trim().length === 0) {
        return res.status(400).json({
            error: "Please enter your Mission Access ID."
        });
    }

    try {
        // Verify event exists and is ACTIVE
        const event = db.prepare(`SELECT id, status FROM events WHERE id = ?`).get(EVENT_ID);

        if (!event) {
            return res.status(404).json({ error: "Event not found." });
        }

        if (event.status !== "ACTIVE") {
            return res.status(400).json({
                error: `The event is currently ${event.status.toLowerCase()}. Participants can only join during an active event.`
            });
        }

        // Normalise access ID the same way as participant-import: lowercase, remove whitespace
        const normalizedAccessId = accessId.toLowerCase().replace(/\s+/g, "");

        // Validate the Mission Access ID against event registration
        const eventParticipant = db.prepare(`
            SELECT ep.id AS event_participant_id, ep.participant_id, ep.access_id, p.full_name
            FROM event_participants ep
            JOIN participants p ON ep.participant_id = p.id
            WHERE ep.event_id = ? AND ep.access_id = ?
        `).get(EVENT_ID, normalizedAccessId);

        if (!eventParticipant) {
            return res.status(404).json({
                error: "Invalid Mission Access ID. Please check and try again."
            });
        }

        // Check whether an attempt already exists for this participant
        const existingAttempt = db.prepare(`
            SELECT id, current_level, status, started_at, completed_at, duration_seconds, session_token_hash
            FROM attempts
            WHERE event_participant_id = ?
        `).get(eventParticipant.event_participant_id);

        if (existingAttempt) {
            // Attempt already exists — resume it
            if (existingAttempt.status === "COMPLETED") {
                // Issue a fresh session for the participant's existing result so
                // the completion screen can be restored on another browser.
                const token = generateSessionToken();
                db.prepare(`
                    UPDATE attempts
                    SET session_token_hash = ?, last_seen_at = CURRENT_TIMESTAMP
                    WHERE id = ?
                `).run(hashToken(token), existingAttempt.id);
                setParticipantCookie(res, token);
                return res.json({
                    success: true,
                    resumed: true,
                    completed: true,
                    currentLevel: existingAttempt.current_level,
                    completedAt: existingAttempt.completed_at,
                    durationSeconds: existingAttempt.duration_seconds,
                    message: "Your mission is already complete."
                });
            }

            // IN_PROGRESS — resume with a fresh session token
            const token = generateSessionToken();
            const tokenHash = hashToken(token);
            db.prepare(`
                UPDATE attempts
                SET session_token_hash = ?, last_seen_at = CURRENT_TIMESTAMP
                WHERE id = ?
            `).run(tokenHash, existingAttempt.id);

            setParticipantCookie(res, token);
            realtime.broadcastParticipantProgress();

            return res.json({
                success: true,
                resumed: true,
                completed: false,
                currentLevel: existingAttempt.current_level,
                message: "Mission resumed."
            });
        }

        // No existing attempt — create one
        const token = generateSessionToken();
        const tokenHash = hashToken(token);
        const attemptId = randomUUID();

        db.prepare(`
            INSERT INTO attempts (id, event_participant_id, current_level, status, started_at, created_at, session_token_hash)
            VALUES (?, ?, 0, 'IN_PROGRESS', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?)
        `).run(attemptId, eventParticipant.event_participant_id, tokenHash);

        setParticipantCookie(res, token);
        realtime.broadcastParticipantProgress();

        return res.json({
            success: true,
            resumed: false,
            completed: false,
            currentLevel: 0,
            message: "Mission initialised."
        });

    } catch (error) {
        console.error("Participant join error:", error.message);
        return res.status(500).json({ error: "Unable to initialise mission." });
    }
});

// Authenticated participant event-state stream.
router.get("/stream", (req, res) => {
    const token = getParticipantToken(req);
    const attempt = validateParticipantToken(token);

    if (!attempt) {
        return rejectParticipantSession(req, res, "No active mission session. Please initialise your mission.");
    }

    realtime.connectParticipant(req, res, attempt);
});

// GET /api/participant/session
// Return the current attempt state for the authenticated participant session.
router.get("/session", (req, res) => {
    const token = getParticipantToken(req);
    const attempt = validateParticipantToken(token);

    if (!attempt) {
        return rejectParticipantSession(req, res, "No active mission session. Please initialise your mission.");
    }

    const event = db.prepare(`SELECT status FROM events WHERE id = ?`).get(EVENT_ID);
    const totalChallenges = db.prepare(`
        SELECT count(*) AS count FROM event_questions WHERE event_id = ?
    `).get(EVENT_ID).count;
    const requestedLevelRaw = req.query.level;
    const requestedLevel = requestedLevelRaw === undefined ? null : Number(requestedLevelRaw);
    const maxUnlockedLevel = attempt.status === "COMPLETED"
        ? totalChallenges
        : Math.min(totalChallenges, attempt.current_level + 1);
    // History entries are only requests. The attempt record remains the source
    // of truth, so an invalid or locked level resolves to the latest unlocked one.
    const viewLevel = requestedLevel !== null && Number.isInteger(requestedLevel) && requestedLevel >= 1 && requestedLevel <= maxUnlockedLevel
        ? requestedLevel
        : (attempt.status === "IN_PROGRESS" ? maxUnlockedLevel : null);
    const challenge = viewLevel !== null
        ? db.prepare(`
            SELECT eq.sequence_number AS sequenceNumber, q.title, q.prompt
            FROM event_questions eq
            JOIN questions q ON q.id = eq.question_id
            WHERE eq.event_id = ? AND eq.sequence_number = ?
        `).get(EVENT_ID, viewLevel) || null
        : null;
    const elapsedSeconds = attempt.status === "COMPLETED"
        ? attempt.duration_seconds
        : calculatePauseAwareDuration(EVENT_ID, attempt.started_at, new Date().toISOString());

    return res.json({
        success: true,
        currentLevel: attempt.current_level,
        viewLevel,
        status: attempt.status,
        completedAt: attempt.completed_at,
        durationSeconds: attempt.duration_seconds,
        elapsedSeconds,
        participantName: attempt.full_name,
        eventStatus: event ? event.status : "UNKNOWN",
        totalChallenges,
        challenge
    });
});

// POST /api/participant/answer
// Submit an answer for the current level. Server validates and advances.
router.post("/answer", (req, res) => {
    const { answer } = req.body || {};
    const token = getParticipantToken(req);

    if (!token) {
        return res.status(401).json({
            error: "No active mission session. Please initialise your mission."
        });
    }

    if (typeof answer !== "string" || answer.trim().length === 0) {
        return res.status(400).json({ error: "Please enter your answer." });
    }

    try {
        const attempt = validateParticipantToken(token);
        if (!attempt) {
            return rejectParticipantSession(req, res, "Invalid or expired session. Please initialise your mission again.");
        }

        // Reject submissions if event is not ACTIVE
        const event = db.prepare(`SELECT status FROM events WHERE id = ?`).get(EVENT_ID);
        if (!event || event.status !== "ACTIVE") {
            return res.status(400).json({
                error: `The event is currently ${event ? event.status.toLowerCase() : "unknown"}. Answer submissions are not accepted.`
            });
        }

        // Reject if attempt already completed
        if (attempt.status === "COMPLETED") {
            return res.status(400).json({ error: "Your mission is already complete." });
        }

        // Determine the question for the current level (sequence_number = current_level + 1)
        const sequenceNumber = attempt.current_level + 1;

        const question = db.prepare(`
            SELECT q.id, q.slug, q.title, q.prompt, q.accepted_answers, q.story
            FROM event_questions eq
            JOIN questions q ON q.id = eq.question_id
            WHERE eq.event_id = ? AND eq.sequence_number = ?
        `).get(EVENT_ID, sequenceNumber);

        if (!question) {
            return res.status(400).json({ error: "No challenge found for current level." });
        }

        // Validate the submitted answer (server-side only — accepted answers never leave this function)
        const correct = isAnswerCorrect(answer, question.accepted_answers);

        // Prepare submission values. The final correct submission is recorded
        // inside its completion transaction; all other submissions are recorded
        // immediately below in their existing paths.
        const submissionId = randomUUID();
        const idempotencyKey = randomUUID();
        const normalized = normalizeAnswer(answer);

        if (correct) {
            const newLevel = attempt.current_level + 1;
            const isFinalLevel = newLevel >= TOTAL_CHALLENGES;

            if (isFinalLevel) {
                // Final level completed — mark attempt COMPLETED, calculate duration,
                // check all-participant completion, and auto-end event if all finished.
                // All in one transaction for concurrency safety.
                const now = new Date().toISOString();

                const result = db.transaction(() => {
                    // Mark only the expected in-progress state as completed. This
                    // makes a duplicate final request harmless rather than letting
                    // it overwrite a concurrent completion.
                    const completion = db.prepare(`
                        UPDATE attempts
                        SET current_level = ?, status = 'COMPLETED', completed_at = ?, last_seen_at = ?
                        WHERE id = ? AND status = 'IN_PROGRESS' AND current_level = ?
                    `).run(newLevel, now, now, attempt.id, attempt.current_level);

                    if (completion.changes === 0) {
                        const completedAttempt = db.prepare(`
                            SELECT status, duration_seconds
                            FROM attempts
                            WHERE id = ?
                        `).get(attempt.id);

                        if (completedAttempt && completedAttempt.status === "COMPLETED") {
                            return { durationSeconds: completedAttempt.duration_seconds, eventEnded: false };
                        }

                        throw new Error("Attempt state changed before completion.");
                    }

                    db.prepare(`
                        INSERT INTO submissions (id, attempt_id, question_id, submitted_answer, normalized_answer, is_correct, idempotency_key, submitted_at)
                        VALUES (?, ?, ?, ?, ?, 1, ?, CURRENT_TIMESTAMP)
                    `).run(submissionId, attempt.id, question.id, answer, normalized, idempotencyKey);

                    // Calculate pause-aware duration using server-recorded timestamps
                    const durationSeconds = calculatePauseAwareDuration(EVENT_ID, attempt.started_at, now);
                    db.prepare(`UPDATE attempts SET duration_seconds = ? WHERE id = ?`).run(durationSeconds, attempt.id);

                    // Check whether every registered participant has completed
                    const registeredCount = db.prepare(`
                        SELECT count(*) AS n
                        FROM event_participants
                        WHERE event_id = ?
                    `).get(EVENT_ID).n;

                    const completedCount = db.prepare(`
                        SELECT count(*) AS n
                        FROM attempts a
                        JOIN event_participants ep ON a.event_participant_id = ep.id
                        WHERE ep.event_id = ?
                        AND a.status = 'COMPLETED'
                    `).get(EVENT_ID).n;

                    let eventEnded = false;

                    // Auto-end only when every registered participant has completed
                    // and there is at least one registered participant. The
                    // conditional update is the one-time gate: only the request
                    // that changes ACTIVE to ENDED records the SYSTEM END action.
                    if (registeredCount > 0 && completedCount >= registeredCount) {
                        const eventEnd = db.prepare(`
                            UPDATE events
                            SET status = 'ENDED', ended_at = ?
                            WHERE id = ? AND status = 'ACTIVE'
                        `).run(now, EVENT_ID);

                        if (eventEnd.changes === 1) {
                            db.prepare(`
                                INSERT INTO event_state_history (event_id, action, actor_type, created_at)
                                VALUES (?, 'END', 'SYSTEM', ?)
                            `).run(EVENT_ID, now);
                            eventEnded = true;
                        }
                    }

                    return { durationSeconds, eventEnded };
                })();

                realtime.broadcastParticipantProgress();
                if (result.eventEnded) realtime.broadcastEventState("ENDED");

                return res.json({
                    success: true,
                    correct: true,
                    completed: true,
                    currentLevel: newLevel,
                    story: question.story,
                    message: result.eventEnded
                        ? "Correct answer. Mission complete! All participants have finished. Event has ended."
                        : "Correct answer. Mission complete!",
                    durationSeconds: result.durationSeconds,
                    eventEnded: result.eventEnded
                });
            }

            // Non-final correct answers remain recorded before advancing.
            db.prepare(`
                INSERT INTO submissions (id, attempt_id, question_id, submitted_answer, normalized_answer, is_correct, idempotency_key, submitted_at)
                VALUES (?, ?, ?, ?, ?, 1, ?, CURRENT_TIMESTAMP)
            `).run(submissionId, attempt.id, question.id, answer, normalized, idempotencyKey);

            // Advance to next level (non-final)
            db.prepare(`
                UPDATE attempts
                SET current_level = ?, last_seen_at = CURRENT_TIMESTAMP
                WHERE id = ?
            `).run(newLevel, attempt.id);

            realtime.broadcastParticipantProgress();

            return res.json({
                success: true,
                correct: true,
                completed: false,
                currentLevel: newLevel,
                story: question.story,
                message: "Correct answer. Advancing to next level."
            });
        }

        // Incorrect answer — no advancement, record attempt
        db.prepare(`
            INSERT INTO submissions (id, attempt_id, question_id, submitted_answer, normalized_answer, is_correct, idempotency_key, submitted_at)
            VALUES (?, ?, ?, ?, ?, 0, ?, CURRENT_TIMESTAMP)
        `).run(submissionId, attempt.id, question.id, answer, normalized, idempotencyKey);

        db.prepare(`UPDATE attempts SET last_seen_at = CURRENT_TIMESTAMP WHERE id = ?`).run(attempt.id);

        return res.json({
            success: false,
            correct: false,
            completed: false,
            currentLevel: attempt.current_level,
            message: "Incorrect answer. Please try again."
        });

    } catch (error) {
        console.error("Participant answer error:", error.message);
        return res.status(500).json({ error: "Unable to process answer." });
    }
});

// GET /api/participant/events
// Return event status for the participant client.
router.get("/events", (req, res) => {
    try {
        const event = db.prepare(`SELECT id, name, status FROM events WHERE id = ?`).get(EVENT_ID);

        if (!event) {
            return res.status(404).json({ error: "Event not found." });
        }

        return res.json({
            success: true,
            event: {
                id: event.id,
                name: event.name,
                status: event.status
            }
        });
    } catch (error) {
        console.error("Participant events error:", error.message);
        return res.status(500).json({ error: "Unable to load event information." });
    }
});

module.exports = router;
