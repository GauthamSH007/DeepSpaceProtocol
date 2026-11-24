
const { randomUUID } = require("crypto");
const db = require("./db");

const challenges = [
    {
        slug: "unknown-transmission",
        title: "LEVEL 01 / UNKNOWN TRANSMISSION",
        prompt: `A distress transmission has been intercepted as a sequence of numbers:

8 - 5 - 12 - 16

The station's emergency decoder uses the following code: A = 1, B = 2, C = 3 ... Z = 26.

Decode the hidden message.`,
        accepted: ["HELP"],
        story: "DISTRESS MESSAGE DECODED. The station's emergency protocol has been identified. Access to the internal systems is now possible."
    },
    {
        slug: "locked-circuit",
        title: "LEVEL 02 / LOCKED CIRCUIT",
        prompt: `The station's emergency access circuit activates according to this Boolean expression:

Y = (A · B) + (A · B̅)

Simplify the expression to determine the final output equation.`,
        accepted: ["A", "Y=A"],
        story: "ACCESS CIRCUIT RESTORED. The main control interface has accepted your logic configuration."
    },
    {
        slug: "sensor-failure",
        title: "LEVEL 03 / SENSOR FAILURE",
        prompt: `The pressure monitoring system has reported inconsistent readings.

Reference voltage: 5.00 V
Permitted deviation: ±0.10 V

Sensor readings:
S1 = 4.96 V
S2 = 5.03 V
S3 = 4.91 V
S4 = 4.62 V

Identify the sensor that has exceeded the permitted tolerance.`,
        accepted: ["S4", "SENSOR4", "4"],
        story: "FAULTY SENSOR IDENTIFIED. The monitoring system has isolated the abnormal reading. Station diagnostics are operational again."
    },
    {
        slug: "lost-frequency",
        title: "LEVEL 04 / LOST FREQUENCY",
        prompt: `The communication receiver is trying to recover a signal containing frequency components up to 3 kHz.

Its current sampling rate is 4 kHz.

Using the Nyquist criterion, determine the minimum theoretical sampling frequency required. Is the current sampling rate sufficient?`,
        accepted: ["6KHZ", "6000HZ", "6000", "6", "NO6KHZ", "NO6000HZ", "NOT6KHZ", "NOT6000HZ"],
        story: "SIGNAL PARAMETERS RESTORED. The receiver's sampling configuration has been identified. The communication channel is ready for power recovery."
    },
    {
        slug: "power-failure",
        title: "LEVEL 05 / POWER FAILURE",
        prompt: `The station's emergency indicator is offline.

Available supply voltage = 12 V
LED forward voltage = 2 V
Required LED current = 20 mA

Calculate the series resistor required to operate the indicator. Give your answer in ohms.`,
        accepted: ["500", "500OHM", "500OHMS", "0.5KOHM"],
        story: "EMERGENCY POWER RESTORED. The indicator circuit has been configured with the correct resistance. The final communication unit is accessible."
    },
    {
        slug: "final-transmission",
        title: "LEVEL 06 / FINAL TRANSMISSION",
        prompt: `The final communication unit uses an RC low-pass filter.

Resistance = 2.2 kΩ
Capacitance = 0.1 μF

Using fc = 1 / (2πRC), calculate the cutoff frequency in Hz. Round your answer to the nearest whole number.`,
        accepted: ["723", "723HZ", "0.723KHZ", "723.43", "723.43HZ"],
        story: "FINAL TRANSMISSION RESTORED. All six systems are operational. The last signal has been recovered. MISSION COMPLETE."
    }
];

const insertQuestion = db.prepare(`
    INSERT OR IGNORE INTO questions
    (id, slug, title, prompt, accepted_answers, story)
    VALUES (?, ?, ?, ?, ?, ?)
`);

const seedQuestions = db.transaction(() => {
    for (const challenge of challenges) {
        insertQuestion.run(
            randomUUID(),
            challenge.slug,
            challenge.title,
            challenge.prompt,
            JSON.stringify(challenge.accepted),
            challenge.story
        );
    }
});

try {
    seedQuestions();

    const result = db.prepare(`
        SELECT slug, title
        FROM questions
        ORDER BY rowid
    `).all();

    console.log("\nCHALLENGE BANK:");
    console.table(result);
    console.log(`Total challenges in database: ${result.length}`);
} catch (error) {
    console.error("Failed to seed challenges:", error);
    process.exitCode = 1;
} finally {
    db.close();
}
