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
const { transitionEvent } = require("../routes/admin");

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

// GET /api/participant/session
// Return the current attempt state for the authenticated participant session.
router.get("/session", (req, res) => {
    const token = getParticipantToken(req);
    const attempt = validateParticipantToken(token);

    if (!attempt) {
        return res.status(401).json({
            error: "No active mission session. Please initialise your mission."
        });
    }

    return res.json({
        success: true,
        currentLevel: attempt.current_level,
        status: attempt.status,
        completedAt: attempt.completed_at,
        durationSeconds: attempt.duration_seconds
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
            return res.status(401).json({
                error: "Invalid or expired session. Please initialise your mission again."
            });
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

        // Record the submission
        const submissionId = randomUUID();
        const idempotencyKey = randomUUID();
        const normalized = normalizeAnswer(answer);

        db.prepare(`
            INSERT INTO submissions (id, attempt_id, question_id, submitted_answer, normalized_answer, is_correct, idempotency_key, submitted_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        `).run(submissionId, attempt.id, question.id, answer, normalized, correct ? 1 : 0, idempotencyKey);

        if (correct) {
            const newLevel = attempt.current_level + 1;
            const isFinalLevel = newLevel >= TOTAL_CHALLENGES;

            if (isFinalLevel) {
                // Final level completed — mark attempt COMPLETED, calculate duration,
                // check all-participant completion, and auto-end event if all finished.
                // All in one transaction for concurrency safety.
                const now = new Date().toISOString();

                const result = db.transaction(() => {
                    // Mark attempt COMPLETED with server-recorded completed_at
                    db.prepare(`
                        UPDATE attempts
                        SET current_level = ?, status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP, last_seen_at = CURRENT_TIMESTAMP
                        WHERE id = ?
                    `).run(newLevel, attempt.id);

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
                    // and there is at least one registered participant.
                    // The transition is performed INSIDE this transaction so that
                    // participant completion and event ending are atomic. We check
                    // event.status === "ACTIVE" before calling transitionEvent so
                    // that a concurrent request that already ended the event does
                    // not cause this participant's completion to roll back.
                    if (registeredCount > 0 && completedCount >= registeredCount) {
                        const currentEvent = db.prepare(`SELECT status FROM events WHERE id = ?`).get(EVENT_ID);
                        if (currentEvent.status === "ACTIVE") {
                            transitionEvent(EVENT_ID, "ACTIVE", "ENDED", "END", "SYSTEM");
                            eventEnded = true;
                        }
                    }

                    return { durationSeconds, eventEnded };
                })();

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

            // Advance to next level (non-final)
            db.prepare(`
                UPDATE attempts
                SET current_level = ?, last_seen_at = CURRENT_TIMESTAMP
                WHERE id = ?
            `).run(newLevel, attempt.id);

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
