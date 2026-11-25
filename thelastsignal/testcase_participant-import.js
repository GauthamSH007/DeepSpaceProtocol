
const db = require("./database/db");

const {
    importParticipants,
    generateAccessId
} = require("./services/participant-import");

console.log("\nTEST 1: Mission Access ID generation");

console.log("Anu Maria  ->", generateAccessId("Anu Maria"));
console.log("Rahul Thomas ->", generateAccessId("Rahul Thomas"));


console.log("\nTEST 2: Valid CSV import");

const validCSV = `full_name
Anu Maria
Rahul Thomas
Adithya S
John Mathew`;

const rollbackTest = db.transaction(() => {
    const count = importParticipants(validCSV);

    console.log(`Successfully processed ${count} participants.`);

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
        console.log(error.message);
    } else {
        throw error;
    }
}


console.log("\nALL IMPORT TESTS FINISHED.");

db.close();
