
const Database = require("better-sqlite3");
const path = require("path");
const fs = require("fs");

// Tests and local tools can point the app at an isolated SQLite file without
// changing the normal production database location.
const databasePath = process.env.DATABASE_PATH
    ? path.resolve(process.env.DATABASE_PATH)
    : path.join(__dirname, "lastsignal.db");

// Create or open the database
const db = new Database(databasePath);

// Enable foreign key enforcement
db.pragma("foreign_keys = ON");

// Enable WAL mode for better concurrent access
db.pragma("journal_mode = WAL");

// Set a busy timeout for concurrent database operations
db.pragma("busy_timeout = 5000");

// Read and execute the database schema
const schemaPath = path.join(__dirname, "schema.sql");
const schema = fs.readFileSync(schemaPath, "utf8");

db.exec(schema);

console.log("THE LAST SIGNAL database connected successfully.");

module.exports = db;
