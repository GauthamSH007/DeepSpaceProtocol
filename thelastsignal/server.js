
if (process.env.SKIP_DOTENV !== "1") require("dotenv").config();

const express = require("express");
const path = require("path");
const db = require("./database/db");

const app = express();
const adminRoutes = require("./routes/admin");
const participantRoutes = require("./routes/participant");
const PORT = process.env.PORT || 3000;

// Parse incoming JSON requests
app.use(express.json({ limit: "20kb" }));

// Admin authentication routes
app.use("/api/admin", adminRoutes);

// Participant routes
app.use("/api/participant", participantRoutes);

// Serve frontend files from the public folder
app.use(express.static(path.join(__dirname, "public")));

// Keep organiser navigation on its own page instead of rendering it beneath
// the participant interface.
app.get("/admin", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "admin.html"));
});

// Basic server and database health check
app.get("/api/health", (req, res) => {
    const result = db.prepare("SELECT 1 AS ok").get();

    res.json({
        status: "running",
        database: result.ok === 1 ? "connected" : "disconnected"
    });
});

// Start the server
app.listen(PORT, () => {
    console.log("-----------------------------------");
    console.log("THE LAST SIGNAL");
    console.log("Mission server is running!");
    console.log(`Local URL: http://localhost:${PORT}`);
    console.log("-----------------------------------");
});
