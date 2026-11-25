
require("dotenv").config();

const express = require("express");
const path = require("path");
const db = require("./database/db");

const app = express();
const adminRoutes = require("./routes/admin");
const PORT = process.env.PORT || 3000;

// Parse incoming JSON requests
app.use(express.json({ limit: "20kb" }));

// Admin authentication routes
app.use("/api/admin", adminRoutes);

// Serve frontend files from the public folder
app.use(express.static(path.join(__dirname, "public")));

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
