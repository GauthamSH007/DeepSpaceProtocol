
const db = require("./database/db");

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


console.log(`\n=== RESULTS: ${passed} passed, ${failed} failed ===`);
if (failed) process.exitCode = 1;

db.close();
