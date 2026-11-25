
require("dotenv").config();

const db = require("./database/db");

const {
    verifyAdminPassword,
    createAdminSession,
    validateAdminSession,
    deleteAdminSession
} = require("./services/admin-auth");

console.log("\nTHE LAST SIGNAL — ADMIN AUTH TEST");

// TEST 1: Incorrect password rejection
console.log("\nTEST 1: Password verification");

const wrongPassword = verifyAdminPassword(
    "definitely-not-the-admin-password"
);

if (wrongPassword === false) {
    console.log("PASS: Incorrect password rejected.");
} else {
    throw new Error("Incorrect password was accepted.");
}


// TEST 2: Session creation
console.log("\nTEST 2: Admin session creation");

const session = createAdminSession();

console.log("PASS: Session created.");
console.log("Expiry:", session.expiresAt);


// TEST 3: Session validation
console.log("\nTEST 3: Session validation");

const valid = validateAdminSession(session.sessionToken);

if (valid) {
    console.log("PASS: Valid session accepted.");
} else {
    throw new Error("Valid session was rejected.");
}


// TEST 4: Session deletion
console.log("\nTEST 4: Admin logout");

deleteAdminSession(session.sessionToken);

const afterLogout = validateAdminSession(session.sessionToken);

if (!afterLogout) {
    console.log("PASS: Deleted session rejected.");
} else {
    throw new Error("Deleted session is still valid.");
}


console.log("\nALL ADMIN AUTH TESTS PASSED.");

db.close();
