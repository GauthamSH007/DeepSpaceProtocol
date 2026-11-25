
async function runTests() {

    const baseURL = `${process.env.TEST_BASE_URL || "http://localhost:3000"}/api/admin`;

    console.log("\nTHE LAST SIGNAL — ADMIN API TESTS");

    // TEST 1: Reject incorrect password
    console.log("\nTEST 1: Incorrect password");

    const loginResponse = await fetch(`${baseURL}/login`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            password: "definitely-wrong-password"
        })
    });

    console.log("HTTP status:", loginResponse.status);

    if (loginResponse.status !== 401) {
        throw new Error("Incorrect password was not rejected.");
    }

    console.log("PASS: Incorrect password rejected.");


    // TEST 2: Reject unauthenticated session
    console.log("\nTEST 2: Session validation");

    const sessionResponse = await fetch(`${baseURL}/session`);

    console.log("HTTP status:", sessionResponse.status);

    if (sessionResponse.status !== 401) {
        throw new Error("Unauthenticated session was accepted.");
    }

    console.log("PASS: Unauthenticated access rejected.");


    // TEST 3: Logout endpoint
    console.log("\nTEST 3: Logout");

    const logoutResponse = await fetch(`${baseURL}/logout`, {
        method: "POST"
    });

    if (!logoutResponse.ok) {
        throw new Error("Logout endpoint failed.");
    }

    console.log("PASS: Logout endpoint working.");


    console.log("\nALL ADMIN API TESTS PASSED.");
}

runTests().catch(error => {
    console.error("\nTEST FAILED:", error.message);
    process.exitCode = 1;
});
