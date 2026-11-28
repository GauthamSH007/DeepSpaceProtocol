const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const net = require("node:net");

const projectDir = __dirname;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "the-last-signal-test-"));
const databasePath = path.join(testDir, "lastsignal.db");
const adminPassword = "isolated-integration-password";
const salt = crypto.randomBytes(16);
const passwordHash = `scrypt$${salt.toString("hex")}$${crypto.scryptSync(adminPassword, salt, 64).toString("hex")}`;
const suiteResults = [];
let serverProcess;
let serverOutput = "";
let allPassed = false;

function runNode(file, env, label = file) {
  const result = spawnSync(process.execPath, [file], { cwd: projectDir, env, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) throw result.error;
  const summary = result.stdout.match(/RESULTS:\s*(\d+) passed,\s*(\d+) failed/i);
  const passed = summary ? Number(summary[1]) : (result.stdout.match(/^\s*PASS:/gm) || []).length;
  const failed = summary ? Number(summary[2]) : (result.stdout.match(/^\s*FAIL:/gm) || []).length;
  suiteResults.push({ label, passed, failed: result.status === 0 ? failed : Math.max(1, failed) });
  if (result.status !== 0) throw new Error(`${label} exited with status ${result.status}`);
  console.log(`Suite count: ${passed} passed, ${failed} failed\n`);
}

function runSeed(file, env) {
  const result = spawnSync(process.execPath, [file], { cwd: projectDir, env, encoding: "utf8", maxBuffer: 2 * 1024 * 1024 });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) throw new Error(`${file} failed to initialize isolated test data.`);
}

function availablePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
}

async function waitForServer(baseUrl) {
  for (let tries = 0; tries < 80; tries++) {
    if (serverProcess.exitCode !== null) throw new Error("Isolated test server exited before becoming ready.");
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch (_) { /* Wait briefly for listen(). */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Isolated test server did not become ready.");
}

async function main() {
  console.log("Preparing isolated SQLite database and test organiser credential. The live database is not used.\n");
  const port = await availablePort();
  const baseUrl = `http://localhost:${port}`;
  const env = {
    ...process.env,
    DATABASE_PATH: databasePath,
    PORT: String(port),
    TEST_PORT: String(port),
    TEST_BASE_URL: baseUrl,
    ADMIN_PASSWORD_HASH: passwordHash,
    SKIP_DOTENV: "1",
    NODE_ENV: "test"
  };

  runNode("testcase_migration_reopen.js", env, "migration-reopen");
  runNode("testcase_migration_event_history_reset.js", env, "migration-event-history-reset");
  runSeed("database/seed.js", env);
  runSeed("database/seed-event.js", env);

  serverProcess = spawn(process.execPath, ["server.js"], {
    cwd: projectDir,
    env,
    stdio: ["ignore", "pipe", "pipe"]
  });
  serverProcess.stdout.on("data", (chunk) => { serverOutput += chunk.toString(); });
  serverProcess.stderr.on("data", (chunk) => { serverOutput += chunk.toString(); });
  await waitForServer(baseUrl);
  console.log("Isolated server ready.\n");

  runNode("testcase_admin-auth.js", env, "admin-auth");
  runNode("testcase_admin-api.js", env, "admin-api");
  runNode("testcase_participant-import.js", env, "participant-import");
  runNode("testcase_reset.js", env, "participant-reset");
  runNode("testcase_phase6_final2.js", env, "phase-6-final");
  runNode("testcase_phase7.js", env, "phase-7");
  runNode("testcase_frontend-integration.js", env, "frontend-integration");
  runNode("testcase_participant-ui.js", env, "participant-ui");
  runNode("testcase_admin-ui.js", env, "admin-ui");
  runNode("testcase_event_recovery.js", env, "event-recovery");
  runNode("testcase_event_reset.js", env, "event-reset");

  allPassed = true;
  const passed = suiteResults.reduce((sum, item) => sum + item.passed, 0);
  const failed = suiteResults.reduce((sum, item) => sum + item.failed, 0);
  console.log("\n=== ISOLATED TEST SUMMARY ===");
  for (const result of suiteResults) console.log(`${result.label}: ${result.passed} passed, ${result.failed} failed`);
  console.log(`TOTAL: ${passed} passed, ${failed} failed`);
}

main().catch((error) => {
  console.error(`\nIsolated test run failed: ${error.message}`);
  if (serverOutput) process.stderr.write(serverOutput);
  process.exitCode = 1;
}).finally(async () => {
  if (serverProcess && serverProcess.exitCode === null) {
    const stopped = new Promise((resolve) => serverProcess.once("exit", resolve));
    serverProcess.kill();
    await Promise.race([stopped, new Promise((resolve) => setTimeout(resolve, 2000))]);
  }
  if (allPassed) {
    try {
      const resolvedTestDir = path.resolve(testDir);
      const resolvedTemp = path.resolve(os.tmpdir());
      if (resolvedTestDir.startsWith(`${resolvedTemp}${path.sep}`) && path.basename(resolvedTestDir).startsWith("the-last-signal-test-")) {
        fs.rmSync(resolvedTestDir, { recursive: true, force: true });
      }
    } catch (_) { /* Keep test artifacts if the OS still has a SQLite handle open. */ }
  } else {
    console.error(`Isolated database retained for diagnosis at ${databasePath}`);
  }
});

