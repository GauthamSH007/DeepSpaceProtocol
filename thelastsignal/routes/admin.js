
const express = require("express");
const router = express.Router();

const multer = require("multer");
const path = require("path");

const { importParticipants } = require("../services/participant-import");

const db = require("../database/db");
const realtime = require("../services/realtime");

const {
    verifyAdminPassword,
    createAdminSession,
    validateAdminSession,
    deleteAdminSession
} = require("../services/admin-auth");

const COOKIE_NAME = "tls_admin_session";
const SESSION_MAX_AGE = 8 * 60 * 60;

// Store uploaded files temporarily in memory
const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 1024 * 1024 // Maximum 1 MB
    }
});

// Read the admin session cookie
function getSessionToken(req) {
    const cookieHeader = req.headers.cookie || "";

    const cookies = cookieHeader.split(";");

    for (const cookie of cookies) {
        const [name, ...valueParts] = cookie.trim().split("=");

        if (name === COOKIE_NAME) {
            return valueParts.join("=");
        }
    }

    return null;
}

// Set a secure HTTP-only cookie
function setSessionCookie(res, token) {
    const secure = process.env.NODE_ENV === "production"
        ? "; Secure"
        : "";

    res.setHeader(
        "Set-Cookie",
        `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MAX_AGE}${secure}`
    );
}

// Clear the admin session cookie
function clearSessionCookie(res) {
    const secure = process.env.NODE_ENV === "production"
        ? "; Secure"
        : "";

    res.setHeader(
        "Set-Cookie",
        `${COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`
    );
}

// Middleware: allow only authenticated organisers
function requireAdmin(req, res, next) {
    const token = getSessionToken(req);

    if (!token || !validateAdminSession(token)) {
        return res.status(401).json({
            error: "Unauthorised. Please log in as an organiser."
        });
    }

    next();
}


// POST /api/admin/login
router.post("/login", (req, res) => {
    const { password } = req.body || {};

    if (typeof password !== "string" || password.length === 0) {
        return res.status(400).json({
            error: "Please enter the organiser password."
        });
    }

    try {
        if (!verifyAdminPassword(password)) {
            return res.status(401).json({
                error: "Incorrect organiser password."
            });
        }

        const session = createAdminSession();

        setSessionCookie(res, session.sessionToken);

        return res.json({
            success: true,
            message: "Organiser authenticated successfully."
        });

    } catch (error) {
        console.error("Admin login error:", error.message);

        return res.status(500).json({
            error: "Unable to complete organiser login."
        });
    }
});


// GET /api/admin/session
router.get("/session", (req, res) => {
    const token = getSessionToken(req);

    if (!token || !validateAdminSession(token)) {
        return res.status(401).json({
            authenticated: false
        });
    }

    return res.json({
        authenticated: true
    });
});


// POST /api/admin/logout
router.post("/logout", (req, res) => {
    const token = getSessionToken(req);

    if (token) {
        deleteAdminSession(token);
    }

    clearSessionCookie(res);

    return res.json({
        success: true,
        message: "Organiser logged out successfully."
    });
});

// All admin routes declared below this line require authentication
router.use(requireAdmin);

// Authenticated organiser live dashboard stream.
router.get("/events", (req, res) => {
    const token = getSessionToken(req);
    realtime.connectAdmin(req, res, token);
});

// Import participants through a CSV file
router.post("/participants/import", (req, res, next) => {

    upload.single("file")(req, res, function (error) {

        if (error) {
            return res.status(400).json({
                error: error.code === "LIMIT_FILE_SIZE"
                    ? "CSV file must be smaller than 1 MB."
                    : error.message
            });
        }

        next();
    });

}, (req, res) => {

    // Check whether a file was uploaded
    if (!req.file) {
        return res.status(400).json({
            error: "Please upload a CSV file."
        });
    }

    // Accept only files with the .csv extension
    if (path.extname(req.file.originalname).toLowerCase() !== ".csv") {
        return res.status(400).json({
            error: "Only CSV files are allowed."
        });
    }

    try {

        const csvContent = req.file.buffer.toString("utf8");

        const importedCount = importParticipants(csvContent);
        realtime.broadcastDashboard();

        return res.json({
            success: true,
            importedCount,
            message: `${importedCount} participants imported successfully.`
        });

    } catch (error) {

        console.error("Participant import error:", error.message);

        return res.status(400).json({
            error: error.message
        });

    }

});

// Reset participants for the event (DRAFT only)
// Deletes event_participants, attempts, submissions, and orphaned participants
router.post("/participants/reset", (req, res) => {

    const EVENT_ID = "last-signal";

    try {

        // Verify event exists and is in DRAFT status
        const event = db.prepare(`SELECT id, status FROM events WHERE id = ?`).get(EVENT_ID);

        if (!event) {
            return res.status(404).json({
                error: "Event not found."
            });
        }

        if (event.status !== "DRAFT") {
            return res.status(400).json({
                error: `Participant reset is only allowed while the event is DRAFT. Current status: ${event.status}.`
            });
        }

        const resetParticipants = db.transaction(() => {

            // Step 1: Get event_participant IDs and participant IDs for this event
            const eventParticipants = db.prepare(`
                SELECT ep.id AS event_participant_id, ep.participant_id
                FROM event_participants ep
                WHERE ep.event_id = ?
            `).all(EVENT_ID);

            const epIds = eventParticipants.map(ep => ep.event_participant_id);
            const participantIds = eventParticipants.map(ep => ep.participant_id);

            let deletedSubmissions = 0;
            let deletedAttempts = 0;
            let deletedEventParticipants = 0;
            let deletedParticipants = 0;

            if (epIds.length > 0) {
                const placeholders = epIds.map(() => "?").join(",");

                // Step 2: Delete submissions linked to attempts of this event's participants
                const submissionsResult = db.prepare(`
                    DELETE FROM submissions
                    WHERE attempt_id IN (
                        SELECT id FROM attempts WHERE event_participant_id IN (${placeholders})
                    )
                `).run(...epIds);
                deletedSubmissions = submissionsResult.changes;

                // Step 3: Delete attempts for this event's participants
                const attemptsResult = db.prepare(`
                    DELETE FROM attempts WHERE event_participant_id IN (${placeholders})
                `).run(...epIds);
                deletedAttempts = attemptsResult.changes;

                // Step 4: Delete event_participants for this event
                const epResult = db.prepare(`DELETE FROM event_participants WHERE event_id = ?`).run(EVENT_ID);
                deletedEventParticipants = epResult.changes;
            }

            // Step 5: Delete participants that were only in this event (now orphaned)
            if (participantIds.length > 0) {
                const pPlaceholders = participantIds.map(() => "?").join(",");
                const participantsResult = db.prepare(`
                    DELETE FROM participants
                    WHERE id IN (${pPlaceholders})
                    AND id NOT IN (SELECT participant_id FROM event_participants)
                `).run(...participantIds);
                deletedParticipants = participantsResult.changes;
            }

            return {
                deletedSubmissions,
                deletedAttempts,
                deletedEventParticipants,
                deletedParticipants
            };
        });

        const result = resetParticipants();
        realtime.broadcastDashboard();

        return res.json({
            success: true,
            message: `Participant reset completed. ${result.deletedEventParticipants} participant registration(s) removed.`,
            removedCount: result.deletedEventParticipants,
            details: {
                submissionsDeleted: result.deletedSubmissions,
                attemptsDeleted: result.deletedAttempts,
                eventParticipantRegistrationsDeleted: result.deletedEventParticipants,
                participantsDeleted: result.deletedParticipants
            }
        });

    } catch (error) {

        console.error("Participant reset error:", error.message);

        return res.status(500).json({
            error: "Unable to reset participants."
        });
    }

});

// List registered participants for the event with progress details
router.get("/participants", (req, res) => {

    const EVENT_ID = "last-signal";

    try {

        const participants = db.prepare(`
            SELECT
                p.id,
                p.full_name,
                ep.access_id,
                ep.registered_at,
                a.current_level,
                a.status AS attempt_status,
                a.completed_at,
                a.duration_seconds
            FROM event_participants ep
            JOIN participants p ON ep.participant_id = p.id
            LEFT JOIN attempts a ON ep.id = a.event_participant_id
            WHERE ep.event_id = ?
            ORDER BY p.full_name
        `).all(EVENT_ID);

        const count = participants.length;

        return res.json({
            success: true,
            eventId: EVENT_ID,
            count,
            participants: participants.map((p) => ({
                id: p.id,
                fullName: p.full_name,
                accessId: p.access_id,
                registeredAt: p.registered_at,
                currentLevel: p.current_level,
                attemptStatus: p.attempt_status,
                completedAt: p.completed_at,
                durationSeconds: p.duration_seconds
            }))
        });

    } catch (error) {

        console.error("Participant list error:", error.message);

        return res.status(500).json({
            error: "Unable to load participants."
        });
    }

});

// Dashboard overview
router.get("/dashboard", (req, res) => {

    const EVENT_ID = "last-signal";

    try {

        const event = db.prepare(`SELECT id, name, status FROM events WHERE id = ?`).get(EVENT_ID);

        if (!event) {
            return res.status(404).json({
                error: "Event not found."
            });
        }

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

        const progress = registeredCount > 0
            ? Math.round((completedCount / registeredCount) * 100)
            : 0;

        return res.json({
            success: true,
            event: {
                id: event.id,
                name: event.name,
                status: event.status
            },
            registeredCount,
            completedCount,
            progress
        });

    } catch (error) {

        console.error("Dashboard error:", error.message);

        return res.status(500).json({
            error: "Unable to load dashboard."
        });
    }

});

// Event details with challenges (accepted answers excluded)
router.get("/event", (req, res) => {

    const EVENT_ID = "last-signal";

    try {

        const event = db.prepare(`SELECT id, name, status FROM events WHERE id = ?`).get(EVENT_ID);

        if (!event) {
            return res.status(404).json({
                error: "Event not found."
            });
        }

        const challenges = db.prepare(`
            SELECT
                eq.sequence_number,
                q.id,
                q.slug,
                q.title,
                q.prompt,
                q.story
            FROM event_questions eq
            JOIN questions q ON q.id = eq.question_id
            WHERE eq.event_id = ?
            ORDER BY eq.sequence_number
        `).all(EVENT_ID);

        return res.json({
            success: true,
            event: {
                id: event.id,
                name: event.name,
                status: event.status
            },
            canReopen: canReopenEvent(EVENT_ID),
            canReset: canResetEvent(EVENT_ID),
            challenges: challenges.map((c) => ({
                sequenceNumber: c.sequence_number,
                id: c.id,
                slug: c.slug,
                title: c.title,
                prompt: c.prompt,
                story: c.story
            }))
        });

    } catch (error) {

        console.error("Event details error:", error.message);

        return res.status(500).json({
            error: "Unable to load event details."
        });
    }

});

// Leaderboard: rank by completion duration, unfinished participants excluded
router.get("/leaderboard", (req, res) => {

    const EVENT_ID = "last-signal";

    try {

        const leaderboard = db.prepare(`
            SELECT
                p.full_name,
                a.completed_at,
                a.duration_seconds
            FROM attempts a
            JOIN event_participants ep ON a.event_participant_id = ep.id
            JOIN participants p ON ep.participant_id = p.id
            WHERE ep.event_id = ?
            AND a.status = 'COMPLETED'
            AND a.duration_seconds IS NOT NULL
            ORDER BY a.duration_seconds ASC, a.completed_at ASC
        `).all(EVENT_ID);

        return res.json({
            success: true,
            eventId: EVENT_ID,
            leaderboard: leaderboard.map((entry, index) => ({
                rank: index + 1,
                fullName: entry.full_name,
                completedAt: entry.completed_at,
                durationSeconds: entry.duration_seconds
            }))
        });

    } catch (error) {

        console.error("Leaderboard error:", error.message);

        return res.status(500).json({
            error: "Unable to load leaderboard."
        });
    }

});

// Helper: validate and execute an event state transition
function transitionEvent(EVENT_ID, fromStatus, toStatus, action, actorType = "ADMIN") {
    const transition = db.transaction(() => {
        const event = db.prepare(`SELECT id, status FROM events WHERE id = ?`).get(EVENT_ID);
        if (!event) throw new Error("Event not found.");
        if (event.status !== fromStatus) {
            throw new Error(`Cannot ${action.toLowerCase()} event: current status is "${event.status}", expected "${fromStatus}".`);
        }

        const now = new Date().toISOString();
        const timestampField = action === "START" ? "started_at"
            : action === "PAUSE" ? "paused_at"
                : action === "END" ? "ended_at" : null;
        const update = timestampField
            ? db.prepare(`UPDATE events SET status = ?, ${timestampField} = ? WHERE id = ? AND status = ?`).run(toStatus, now, EVENT_ID, fromStatus)
            : db.prepare(`UPDATE events SET status = ? WHERE id = ? AND status = ?`).run(toStatus, EVENT_ID, fromStatus);
        if (update.changes !== 1) throw new Error("Event state changed before the transition completed.");

        db.prepare(`
            INSERT INTO event_state_history (event_id, action, actor_type, created_at)
            VALUES (?, ?, ?, ?)
        `).run(EVENT_ID, action, actorType, now);
        return { id: EVENT_ID, status: toStatus };
    });
    return transition.immediate();
}

function latestEventHistory(EVENT_ID) {
    return db.prepare(`
        SELECT action, actor_type FROM event_state_history
        WHERE event_id = ? ORDER BY id DESC LIMIT 1
    `).get(EVENT_ID);
}

function canReopenEvent(EVENT_ID) {
    const event = db.prepare("SELECT status FROM events WHERE id = ?").get(EVENT_ID);
    const latest = latestEventHistory(EVENT_ID);
    return Boolean(event && event.status === "ENDED" && latest && latest.action === "END" && latest.actor_type === "ADMIN");
}

function canResetEvent(EVENT_ID) {
    const event = db.prepare(`SELECT status, started_at, paused_at, ended_at, winner_event_participant_id
        FROM events WHERE id = ?`).get(EVENT_ID);
    if (!event) return false;
    const latest = latestEventHistory(EVENT_ID);
    return !(event.status === "DRAFT" && !event.started_at
        && !event.paused_at && !event.ended_at && !event.winner_event_participant_id
        && latest?.action === "RESET");
}

// Emergency recovery: only the most recent manual organiser END is recoverable.
router.post("/event/reopen", (req, res) => {
    const EVENT_ID = "last-signal";
    try {
        const reopen = db.transaction(() => {
            const event = db.prepare("SELECT id, status FROM events WHERE id = ?").get(EVENT_ID);
            if (!event) {
                const error = new Error("Event not found.");
                error.statusCode = 404;
                throw error;
            }
            if (event.status !== "ENDED") {
                const error = new Error(`Only an ENDED event can be reopened. Current status: ${event.status}.`);
                error.statusCode = 409;
                throw error;
            }

            const latest = latestEventHistory(EVENT_ID);
            if (!latest || latest.action !== "END" || latest.actor_type !== "ADMIN") {
                const error = new Error("This event ended automatically or its latest termination was not a manual organiser END; it cannot be reopened.");
                error.statusCode = 409;
                throw error;
            }

            const now = new Date().toISOString();
            const update = db.prepare(`
                UPDATE events SET status = 'ACTIVE'
                WHERE id = ? AND status = 'ENDED'
            `).run(EVENT_ID);
            if (update.changes !== 1) {
                const error = new Error("Event state changed before recovery completed. Refresh Mission Control and try again.");
                error.statusCode = 409;
                throw error;
            }
            db.prepare(`
                INSERT INTO event_state_history (event_id, action, actor_type, created_at)
                VALUES (?, 'REOPEN', 'ADMIN', ?)
            `).run(EVENT_ID, now);
            return { id: EVENT_ID, status: "ACTIVE" };
        });

        const result = reopen.immediate();
        realtime.broadcastEventState("ACTIVE", "Emergency recovery complete. The event is reopened; unfinished participants may continue.");
        return res.json({ success: true, message: "Event reopened. Existing progress and results were preserved.", event: result });
    } catch (error) {
        return res.status(error.statusCode || 409).json({ error: error.message });
    }
});

// RESET EVENT is distinct from participant-only reset and emergency REOPEN.
// It resets lifecycle state and progress while preserving registrations and history.
router.post("/event/reset", (req, res) => {
    const EVENT_ID = "last-signal";
    try {
        const reset = db.transaction(() => {
            const event = db.prepare(`
                SELECT id, status, started_at, paused_at, ended_at, winner_event_participant_id
                FROM events WHERE id = ?
            `).get(EVENT_ID);
            if (!event) {
                const error = new Error("Event not found.");
                error.statusCode = 404;
                throw error;
            }

            const latest = latestEventHistory(EVENT_ID);
            const alreadyFresh = event.status === "DRAFT"
                && !event.started_at && !event.paused_at && !event.ended_at
                && !event.winner_event_participant_id && latest?.action === "RESET";
            if (alreadyFresh) {
                const error = new Error("The event is already reset and ready in DRAFT.");
                error.statusCode = 409;
                throw error;
            }

            const now = new Date().toISOString();
            const preservedRegistrations = db.prepare(`
                SELECT count(*) AS count FROM event_participants WHERE event_id = ?
            `).get(EVENT_ID).count;

            // Submissions reference attempts; remove them first, then attempts.
            // Registrations and participant identities remain untouched.
            db.prepare(`
                DELETE FROM submissions
                WHERE attempt_id IN (
                    SELECT a.id FROM attempts a
                    JOIN event_participants ep ON ep.id = a.event_participant_id
                    WHERE ep.event_id = ?
                )
            `).run(EVENT_ID);
            db.prepare(`
                DELETE FROM attempts
                WHERE event_participant_id IN (SELECT id FROM event_participants WHERE event_id = ?)
            `).run(EVENT_ID);

            const updated = db.prepare(`
                UPDATE events
                SET status = 'DRAFT', started_at = NULL, paused_at = NULL,
                    ended_at = NULL, winner_event_participant_id = NULL
                WHERE id = ? AND status = ?
            `).run(EVENT_ID, event.status);
            if (updated.changes !== 1) {
                const error = new Error("Event state changed before reset completed. Refresh Mission Control and try again.");
                error.statusCode = 409;
                throw error;
            }
            db.prepare(`
                INSERT INTO event_state_history (event_id, action, actor_type, created_at)
                VALUES (?, 'RESET', 'ADMIN', ?)
            `).run(EVENT_ID, now);
            return { id: EVENT_ID, status: "DRAFT", preservedRegistrations };
        });

        const result = reset.immediate();
        realtime.broadcastEventState("DRAFT", "Mission Control reset the event to DRAFT. Your previous progress has been cleared; your registration and Mission Access ID are preserved.", "RESET");
        return res.json({
            success: true,
            message: `Event reset to DRAFT. ${result.preservedRegistrations} registration(s) and Mission Access ID(s) were preserved; participant attempts and submissions were cleared.`,
            event: { id: result.id, status: result.status, canReset: false },
            preservedCount: result.preservedRegistrations
        });
    } catch (error) {
        if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
        console.error("Event reset error:", error.message);
        return res.status(500).json({ error: "Unable to reset the event. No changes were committed." });
    }
});

// Start event: DRAFT -> ACTIVE
router.post("/event/start", (req, res) => {

    const EVENT_ID = "last-signal";

    try {

        const result = transitionEvent(EVENT_ID, "DRAFT", "ACTIVE", "START");
        realtime.broadcastEventState("ACTIVE");

        return res.json({
            success: true,
            message: "Event started.",
            event: result
        });

    } catch (error) {

        console.error("Event start error:", error.message);

        return res.status(400).json({
            error: error.message
        });
    }

});

// Pause event: ACTIVE -> PAUSED
router.post("/event/pause", (req, res) => {

    const EVENT_ID = "last-signal";

    try {

        const result = transitionEvent(EVENT_ID, "ACTIVE", "PAUSED", "PAUSE");
        realtime.broadcastEventState("PAUSED");

        return res.json({
            success: true,
            message: "Event paused.",
            event: result
        });

    } catch (error) {

        console.error("Event pause error:", error.message);

        return res.status(400).json({
            error: error.message
        });
    }

});

// Resume event: PAUSED -> ACTIVE
router.post("/event/resume", (req, res) => {

    const EVENT_ID = "last-signal";

    try {

        const result = transitionEvent(EVENT_ID, "PAUSED", "ACTIVE", "RESUME");
        realtime.broadcastEventState("ACTIVE");

        return res.json({
            success: true,
            message: "Event resumed.",
            event: result
        });

    } catch (error) {

        console.error("Event resume error:", error.message);

        return res.status(400).json({
            error: error.message
        });
    }

});

// End event: ACTIVE -> ENDED (manual organiser termination)
// An authenticated organiser may end an ACTIVE event at any time, even when
// participants are unfinished. Automatic completion (when every registered
// participant finishes all eight challenges) is handled in Phase 6.
router.post("/event/end", (req, res) => {

    const EVENT_ID = "last-signal";

    try {

        const result = transitionEvent(EVENT_ID, "ACTIVE", "ENDED", "END");
        realtime.broadcastEventState("ENDED");

        return res.json({
            success: true,
            message: "Event ended manually by organiser.",
            event: result
        });

    } catch (error) {

        console.error("Event end error:", error.message);

        return res.status(400).json({
            error: error.message
        });
    }

});

module.exports = router;
module.exports.transitionEvent = transitionEvent;
