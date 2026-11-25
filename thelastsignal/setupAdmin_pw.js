
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const envPath = path.join(__dirname, ".env");

if (!fs.existsSync(envPath)) {
    console.error(".env file not found.");
    process.exit(1);
}

console.log("\nTHE LAST SIGNAL — ADMIN SETUP");
console.log("Choose a strong organiser password.");
console.log("Your password will not be displayed while typing.\n");

if (!process.stdin.isTTY) {
    console.error("Run this script in the VS Code terminal.");
    process.exit(1);
}

process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
process.stdin.resume();

let password = "";

process.stdout.write("Organiser password: ");

process.stdin.on("data", (key) => {

    if (key === "\u0003") {
        process.stdin.setRawMode(false);
        process.exit();
    }

    if (key === "\r" || key === "\n") {

        process.stdin.setRawMode(false);
        process.stdin.pause();

        const salt = crypto.randomBytes(16);
        const hash = crypto.scryptSync(password, salt, 64);

        const passwordHash =
            `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;

        const sessionSecret =
            crypto.randomBytes(32).toString("hex");

        let envContent = fs.readFileSync(envPath, "utf8");

        function updateEnv(key, value) {
            const line = new RegExp(`^${key}=.*$`, "m");

            if (line.test(envContent)) {
                envContent = envContent.replace(line, `${key}=${value}`);
            } else {
                envContent += `\n${key}=${value}`;
            }
        }

        updateEnv("ADMIN_PASSWORD_HASH", passwordHash);
        updateEnv("SESSION_SECRET", sessionSecret);

        fs.writeFileSync(envPath, envContent);

        password = "";

        console.log("\n\nSecurity credentials generated successfully.");
        console.log("Saved to .env");
        console.log("Keep this file private. Never commit it to GitHub.");

        process.exit(0);
    }

    if (key === "\u007f" || key === "\b") {
        password = password.slice(0, -1);
        return;
    }

    if (key.length === 1 && key >= " ") {
        password += key;
    }
});
