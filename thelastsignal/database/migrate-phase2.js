const Database = require("better-sqlite3");
const path = require("path");
const { randomUUID } = require("crypto");

const dbPath = path.join(__dirname, "lastsignal.db");
const EVENT_ID = "last-signal";

const EXPECTED_EIGHT = [
    { sequence_number: 1, slug: "unknown-transmission" },
    { sequence_number: 2, slug: "locked-circuit" },
    { sequence_number: 3, slug: "sensor-failure" },
    { sequence_number: 4, slug: "lost-frequency" },
    { sequence_number: 5, slug: "power-failure" },
    { sequence_number: 6, slug: "orbital-telemetry" },
    { sequence_number: 7, slug: "deep-space-link" },
    { sequence_number: 8, slug: "final-transmission" }
];

const EXPECTED_SIX = [
    { sequence_number: 1, slug: "unknown-transmission" },
    { sequence_number: 2, slug: "locked-circuit" },
    { sequence_number: 3, slug: "sensor-failure" },
    { sequence_number: 4, slug: "lost-frequency" },
    { sequence_number: 5, slug: "power-failure" },
    { sequence_number: 6, slug: "final-transmission" }
];

const NEW_QUESTIONS = [
    {
        slug: "orbital-telemetry",
        title: "LEVEL 06 / ORBITAL TELEMETRY",
        prompt: `The orbital telemetry system has received an analogue voltage signal from a damaged spacecraft sensor.

The onboard 10-bit ADC (Analog-to-Digital Converter) has the following specifications:

Reference voltage: 5 V
ADC resolution: 10 bits
Digital reading: 614

The ADC output ranges from 0 to 1023, corresponding to 0 V to 5 V.

Using the formula:

Vin = (ADC reading / 1023) × Vref

Calculate the input voltage. Round your answer to two decimal places.`,
        accepted: ["3", "3.0", "3.00", "3V", "3.0V", "3.00V", "3000mV", "3000MV"],
        story: "TELEMETRY CALIBRATED. The spacecraft's sensor readings have been successfully recovered. Orbital communication systems are responding again."
    },
    {
        slug: "deep-space-link",
        title: "LEVEL 07 / DEEP SPACE LINK",
        prompt: `The deep-space communication receiver uses a capacitor to filter unwanted high-frequency interference.

The filter capacitor has the following specifications:

Capacitance = 0.1 μF
Signal frequency = 1 kHz

The capacitive reactance is calculated using:

Xc = 1 / (2πfC)

Calculate the capacitive reactance in ohms. Round your answer to the nearest whole number.`,
        accepted: ["1592", "1592OHM", "1592OHMS", "1.592KOHM", "1.592KOHMS"],
        story: "FREQUENCY INTERFERENCE ISOLATED. The receiver's capacitive filter has been calibrated. The final transmission channel is now accessible."
    }
];

const db = new Database(dbPath);
db.pragma("foreign_keys = ON");

try {
    // 1. Check for exact completed eight-level state FIRST (idempotency)
    const current = db.prepare(`
        SELECT eq.sequence_number, q.slug
        FROM event_questions eq
        JOIN questions q ON q.id = eq.question_id
        WHERE eq.event_id = ?
        ORDER BY eq.sequence_number
    `).all(EVENT_ID);

    const alreadyMigrated = current.length === EXPECTED_EIGHT.length &&
        current.every((row, i) =>
            row.sequence_number === EXPECTED_EIGHT[i].sequence_number &&
            row.slug === EXPECTED_EIGHT[i].slug
        );

    if (alreadyMigrated) {
        console.log("Migration already applied. Eight challenges in correct order. No changes needed.");
        process.exit(0);
    }

    // 2. Validate current state — must be exactly six-level DRAFT
    const event = db.prepare("SELECT status FROM events WHERE id = ?").get(EVENT_ID);
    if (!event) throw new Error(`Event ${EVENT_ID} not found. Aborting.`);
    if (event.status !== "DRAFT") throw new Error(`Event status is "${event.status}", expected DRAFT. Aborting.`);

    const qCount = db.prepare("SELECT count(*) AS n FROM questions").get().n;
    if (qCount !== 6) throw new Error(`Expected 6 questions, found ${qCount}. Aborting.`);

    if (current.length !== EXPECTED_SIX.length) {
        throw new Error(`Expected ${EXPECTED_SIX.length} event_questions, found ${current.length}. Aborting.`);
    }
    for (let i = 0; i < current.length; i++) {
        if (current[i].sequence_number !== EXPECTED_SIX[i].sequence_number ||
            current[i].slug !== EXPECTED_SIX[i].slug) {
            throw new Error(
                `Unexpected state at position ${i + 1}: expected ${EXPECTED_SIX[i].slug}@${EXPECTED_SIX[i].sequence_number}, ` +
                `found ${current[i].slug}@${current[i].sequence_number}. Aborting.`
            );
        }
    }

    // Reject if new slugs already exist (partial prior migration)
    const unexpected = db.prepare("SELECT slug FROM questions WHERE slug IN (?, ?)")
        .all("orbital-telemetry", "deep-space-link");
    if (unexpected.length > 0) {
        throw new Error(
            `New challenge slugs already present: ${unexpected.map((x) => x.slug).join(", ")}. Aborting.`
        );
    }

    // 3. All changes + verification inside ONE transaction
    const migrate = db.transaction(() => {
        const insQ = db.prepare(`
            INSERT INTO questions (id, slug, title, prompt, accepted_answers, story)
            VALUES (?, ?, ?, ?, ?, ?)
        `);
        for (const q of NEW_QUESTIONS) {
            insQ.run(randomUUID(), q.slug, q.title, q.prompt, JSON.stringify(q.accepted), q.story);
        }

        // Update final-transmission title (level number 06 -> 08)
        db.prepare(`UPDATE questions SET title = ? WHERE slug = ?`)
            .run("LEVEL 08 / FINAL TRANSMISSION", "final-transmission");

        // Move final-transmission 6 -> 8 FIRST (frees sequence 6)
        db.prepare(`UPDATE event_questions SET sequence_number = 8 WHERE event_id = ? AND sequence_number = 6`)
            .run(EVENT_ID);

        const getQ = db.prepare("SELECT id FROM questions WHERE slug = ?");
        const insEQ = db.prepare(`
            INSERT INTO event_questions (id, event_id, question_id, sequence_number)
            VALUES (?, ?, ?, ?)
        `);
        insEQ.run(`${EVENT_ID}-orbital-telemetry`, EVENT_ID, getQ.get("orbital-telemetry").id, 6);
        insEQ.run(`${EVENT_ID}-deep-space-link`, EVENT_ID, getQ.get("deep-space-link").id, 7);

        // Verification INSIDE transaction — throws roll back everything
        const final = db.prepare(`
            SELECT eq.sequence_number, q.slug
            FROM event_questions eq
            JOIN questions q ON q.id = eq.question_id
            WHERE eq.event_id = ?
            ORDER BY eq.sequence_number
        `).all(EVENT_ID);

        if (final.length !== EXPECTED_EIGHT.length) {
            throw new Error(`Expected ${EXPECTED_EIGHT.length} event_questions, found ${final.length}. Rolling back.`);
        }
        for (let i = 0; i < final.length; i++) {
            if (final[i].sequence_number !== EXPECTED_EIGHT[i].sequence_number ||
                final[i].slug !== EXPECTED_EIGHT[i].slug) {
                throw new Error(
                    `Verification failed at position ${i + 1}: expected ${EXPECTED_EIGHT[i].slug}@${EXPECTED_EIGHT[i].sequence_number}, ` +
                    `found ${final[i].slug}@${final[i].sequence_number}. Rolling back.`
                );
            }
        }
        if (db.prepare("SELECT count(*) AS n FROM questions").get().n !== 8) {
            throw new Error("Expected 8 questions. Rolling back.");
        }
        if (db.prepare("SELECT title FROM questions WHERE slug = ?").get("final-transmission").title !==
            "LEVEL 08 / FINAL TRANSMISSION") {
            throw new Error("final-transmission title wrong. Rolling back.");
        }
    });

    migrate();
    console.log("Migration successful. Eight challenges in correct order.");
} catch (error) {
    console.error("MIGRATION FAILED:", error.message);
    process.exitCode = 1;
} finally {
    db.close();
}
