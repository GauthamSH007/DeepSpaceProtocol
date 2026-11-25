
const db = require("./db");

const eventId = "last-signal";

const challengeOrder = [
    "unknown-transmission",
    "locked-circuit",
    "sensor-failure",
    "lost-frequency",
    "power-failure",
    "orbital-telemetry",
    "deep-space-link",
    "final-transmission"
];

const createEvent = db.transaction(() => {
    // Make sure all eight challenges exist before creating the event.
    const findQuestion = db.prepare(`
        SELECT id, slug
        FROM questions
        WHERE slug = ?
    `);

    const questions = challengeOrder.map((slug) => {
        const question = findQuestion.get(slug);

        if (!question) {
            throw new Error(`Missing challenge: ${slug}`);
        }

        return question;
    });

    // Create the event if it doesn't already exist.
    db.prepare(`
        INSERT OR IGNORE INTO events (id, name, status)
        VALUES (?, ?, 'DRAFT')
    `).run(eventId, "THE LAST SIGNAL");

    // Assign the eight challenges to this event.
    const insertEventQuestion = db.prepare(`
        INSERT OR IGNORE INTO event_questions
        (id, event_id, question_id, sequence_number)
        VALUES (?, ?, ?, ?)
    `);

    questions.forEach((question, index) => {
        insertEventQuestion.run(
            `${eventId}-${question.slug}`,
            eventId,
            question.id,
            index + 1
        );
    });
});

try {
    createEvent();

    const event = db.prepare(`
        SELECT id, name, status
        FROM events
        WHERE id = ?
    `).get(eventId);

    const assignedChallenges = db.prepare(`
        SELECT
            eq.sequence_number,
            q.title
        FROM event_questions eq
        JOIN questions q ON q.id = eq.question_id
        WHERE eq.event_id = ?
        ORDER BY eq.sequence_number
    `).all(eventId);

    console.log("\nEVENT CREATED:");
    console.table([event]);

    console.log("\nEVENT CHALLENGE ORDER:");
    console.table(assignedChallenges);

    console.log(`\nTotal assigned challenges: ${assignedChallenges.length}`);
} catch (error) {
    console.error("Failed to create event:", error);
    process.exitCode = 1;
} finally {
    db.close();
}
