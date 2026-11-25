
const express = require("express");
const router = express.Router();

const {
    verifyAdminPassword,
    createAdminSession,
    validateAdminSession,
    deleteAdminSession
} = require("../services/admin-auth");

const COOKIE_NAME = "tls_admin_session";
const SESSION_MAX_AGE = 8 * 60 * 60;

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

module.exports = router;
