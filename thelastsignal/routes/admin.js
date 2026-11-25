
const express = require("express");
const router = express.Router();

const multer = require("multer");
const path = require("path");

const { importParticipants } = require("../services/participant-import");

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

module.exports = router;
