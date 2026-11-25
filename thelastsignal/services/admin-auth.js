
const crypto = require("crypto");
const { randomUUID } = require("crypto");
const db = require("../database/db");

const SESSION_DURATION_HOURS = 8;

// Verify the organiser password against the stored scrypt hash
function verifyAdminPassword(password) {

    const storedHash = process.env.ADMIN_PASSWORD_HASH;

    if (!storedHash) {
        throw new Error("Admin password hash is not configured.");
    }

    const parts = storedHash.split("$");

    if (parts.length !== 3 || parts[0] !== "scrypt") {
        throw new Error("Invalid admin password hash format.");
    }

    const salt = Buffer.from(parts[1], "hex");
    const expectedHash = Buffer.from(parts[2], "hex");

    const actualHash = crypto.scryptSync(
        password,
        salt,
        expectedHash.length
    );

    return (
        actualHash.length === expectedHash.length &&
        crypto.timingSafeEqual(actualHash, expectedHash)
    );
}


// Generate a new admin session
function createAdminSession() {

    const sessionToken = crypto.randomBytes(32).toString("hex");

    const tokenHash = crypto
        .createHash("sha256")
        .update(sessionToken)
        .digest("hex");

    const sessionId = randomUUID();

    const expiresAt = new Date(
        Date.now() + SESSION_DURATION_HOURS * 60 * 60 * 1000
    ).toISOString();

    db.prepare(`
        INSERT INTO admin_sessions
        (id, token_hash, expires_at)
        VALUES (?, ?, ?)
    `).run(sessionId, tokenHash, expiresAt);

    return {
        sessionToken,
        expiresAt
    };
}


// Validate an admin session token
function validateAdminSession(sessionToken) {

    if (
        typeof sessionToken !== "string" ||
        !/^[a-f0-9]{64}$/i.test(sessionToken)
    ) {
        return false;
    }

    const tokenHash = crypto
        .createHash("sha256")
        .update(sessionToken)
        .digest("hex");

    const session = db.prepare(`
        SELECT id
        FROM admin_sessions
        WHERE token_hash = ?
        AND expires_at > ?
    `).get(tokenHash, new Date().toISOString());

    if (!session) {
        return false;
    }

    db.prepare(`
        UPDATE admin_sessions
        SET last_seen_at = CURRENT_TIMESTAMP
        WHERE id = ?
    `).run(session.id);

    return true;
}


// Delete an admin session during logout
function deleteAdminSession(sessionToken) {

    if (
        typeof sessionToken !== "string" ||
        !/^[a-f0-9]{64}$/i.test(sessionToken)
    ) {
        return;
    }

    const tokenHash = crypto
        .createHash("sha256")
        .update(sessionToken)
        .digest("hex");

    db.prepare(`
        DELETE FROM admin_sessions
        WHERE token_hash = ?
    `).run(tokenHash);
}

module.exports = {
    verifyAdminPassword,
    createAdminSession,
    validateAdminSession,
    deleteAdminSession
};
