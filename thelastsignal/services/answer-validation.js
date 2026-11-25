const crypto = require("crypto");
const db = require("../database/db");

const EVENT_ID = "last-signal";
const TOTAL_CHALLENGES = 8;

// Normalise an answer for comparison: trim, uppercase, collapse internal whitespace.
// Punctuation, dots, units and trailing characters are intentionally preserved so
// that variants such as "3.00V", "3000MV", "Y=A", "0.5KOHM" match exactly.
function normalizeAnswer(answer) {
    if (typeof answer !== "string") return "";
    return answer.trim().toUpperCase().replace(/\s+/g, "");
}

// Check whether a submitted answer matches any of the accepted answers for a question.
function isAnswerCorrect(submittedAnswer, acceptedAnswersJson) {
    const normalized = normalizeAnswer(submittedAnswer);
    const accepted = JSON.parse(acceptedAnswersJson);
    return accepted.some((a) => normalizeAnswer(a) === normalized);
}

// Generate a cryptographically random session token.
function generateSessionToken() {
    return crypto.randomBytes(32).toString("hex");
}

// SHA-256 hash of a session token for storage (never store raw tokens).
function hashToken(token) {
    return crypto.createHash("sha256").update(token).digest("hex");
}

// Read the participant session token from the request cookie.
function getParticipantToken(req) {
    const cookieHeader = req.headers.cookie || "";
    const cookies = cookieHeader.split(";");
    for (const cookie of cookies) {
        const [name, ...valueParts] = cookie.trim().split("=");
        if (name === "tls_participant_session") {
            return valueParts.join("=");
        }
    }
    return null;
}

// Set a secure HTTP-only participant session cookie.
function setParticipantCookie(res, token) {
    const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
    res.setHeader(
        "Set-Cookie",
        `tls_participant_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${8 * 60 * 60}${secure}`
    );
}

// Clear the participant session cookie.
function clearParticipantCookie(res) {
    const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
    res.setHeader(
        "Set-Cookie",
        `tls_participant_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`
    );
}

// Validate a participant session token and return the associated attempt.
// Returns null if the token is invalid or not associated with this event.
function validateParticipantToken(token) {
    if (!token || typeof token !== "string") return null;

    const tokenHash = hashToken(token);
    const attempt = db.prepare(`
        SELECT
            a.id,
            a.event_participant_id,
            a.current_level,
            a.status,
            a.started_at,
            a.completed_at,
            a.duration_seconds,
            a.session_token_hash,
            ep.participant_id,
            ep.access_id,
            p.full_name
        FROM attempts a
        JOIN event_participants ep ON a.event_participant_id = ep.id
        JOIN participants p ON ep.participant_id = p.id
        WHERE a.session_token_hash = ?
        AND ep.event_id = ?
    `).get(tokenHash, EVENT_ID);

    return attempt;
}

module.exports = {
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
};
