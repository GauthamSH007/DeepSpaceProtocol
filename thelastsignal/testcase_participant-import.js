
const db = require("./database/db");
const { randomUUID } = require("node:crypto");

const {
    importParticipants,
    generateAccessId
} = require("./services/participant-import");

let passed = 0;
let failed = 0;
function assert(condition, description) {
    console.log(`  ${condition ? "PASS" : "FAIL"}: ${description}`);
    if (condition) passed++; else failed++;
}

console.log("\nTEST 1: Mission Access ID generation");

console.log("Anu Maria  ->", generateAccessId("Anu Maria"));
console.log("Rahul Thomas ->", generateAccessId("Rahul Thomas"));
assert(generateAccessId("Anu Maria") === "anumaria", "Access IDs remove whitespace and lowercase names");


console.log("\nTEST 2: Valid CSV import");

const validCSV = `full_name
Anu Maria
Rahul Thomas
Adithya S
John Mathew`;

const rollbackTest = db.transaction(() => {
    const count = importParticipants(validCSV);

    console.log(`Successfully processed ${count} participants.`);
    assert(count === 4, "Valid CSV imports all rows");

    // Deliberately roll back the test data
    throw new Error("ROLLBACK_TEST");
});

try {
    rollbackTest();
} catch (error) {
    if (error.message !== "ROLLBACK_TEST") {
        throw error;
    }

    console.log("Test data rolled back successfully.");
}


console.log("\nTEST 3: Duplicate Mission Access ID rejection");

const duplicateCSV = `full_name
Anu Maria
AnuMaria
Rahul Thomas`;

try {
    importParticipants(duplicateCSV);

    console.error("FAIL: Duplicate IDs were accepted.");
    process.exitCode = 1;

} catch (error) {
    if (error.message.includes("Duplicate Mission Access IDs")) {
        console.log("PASS: Duplicate IDs rejected.");
        passed++;
        console.log(error.message);
    } else {
        throw error;
    }
}

console.log("\nTEST 4: Invalid headers and atomic duplicate rejection");
const beforeInvalid = db.prepare("SELECT count(*) AS n FROM participants").get().n;
for (const [csv, expected, label] of [
    ["name\nNew Person", /column named \"full_name\"/, "Invalid CSV header is rejected"],
    ["full_name\nNew Person\nNewPerson", /Duplicate Mission Access IDs/, "Duplicate generated IDs reject the whole CSV"]
]) {
    let rejected = false;
    try { importParticipants(csv); } catch (error) { rejected = expected.test(error.message); }
    assert(rejected, label);
    assert(db.prepare("SELECT count(*) AS n FROM participants").get().n === beforeInvalid,
        `${label}: no participant rows were partially inserted`);
}

console.log("\nTEST 5: Existing ID conflicts reject the entire CSV");
const existingParticipantId = randomUUID();
const existingRegistrationId = randomUUID();
db.prepare("INSERT INTO participants (id,full_name) VALUES (?,?)").run(existingParticipantId, "Existing Person");
db.prepare("INSERT INTO event_participants (id,event_id,participant_id,access_id) VALUES (?,?,?,?)")
    .run(existingRegistrationId, "last-signal", existingParticipantId, "existingperson");
const beforeConflict = db.prepare("SELECT count(*) AS n FROM participants").get().n;
let conflictRejected = false;
try { importParticipants("full_name\nNew Candidate\nExisting Person"); }
catch (error) { conflictRejected = /Existing Mission Access ID conflicts/.test(error.message); }
assert(conflictRejected, "Existing registered Mission Access ID conflict is rejected");
assert(db.prepare("SELECT count(*) AS n FROM participants").get().n === beforeConflict,
    "Existing ID conflict inserts none of the other names in that file");
db.prepare("DELETE FROM event_participants WHERE id=?").run(existingRegistrationId);
db.prepare("DELETE FROM participants WHERE id=?").run(existingParticipantId);


console.log(`\n=== RESULTS: ${passed} passed, ${failed} failed ===`);
if (failed) process.exitCode = 1;

db.close();
