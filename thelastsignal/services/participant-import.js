
const { parse } = require("csv-parse/sync");
const { randomUUID } = require("crypto");
const db = require("../database/db");

const EVENT_ID = "last-signal";

function generateAccessId(fullName) {
    return fullName.toLowerCase().replace(/\s+/g, "");
}

function importParticipants(csvContent) {

    // 1. Parse the CSV
    let records;

    try {
        records = parse(csvContent, {
            columns: true,
            skip_empty_lines: true,
            trim: true,
            bom: true
        });
    } catch (error) {
        throw new Error(`Invalid CSV file: ${error.message}`);
    }

    // 2. Validate CSV structure
    if (records.length === 0) {
        throw new Error("The CSV file contains no participants.");
    }

    if (!records.every(record =>
        Object.prototype.hasOwnProperty.call(record, "full_name")
    )) {
        throw new Error(
            'CSV must contain a column named "full_name".'
        );
    }

    // 3. Validate names and generate Access IDs
    const participants = records.map((record, index) => {

        const fullName = String(record.full_name || "").trim();

        if (!fullName) {
            throw new Error(
                `Participant name is missing at CSV row ${index + 2}.`
            );
        }

        return {
            fullName,
            accessId: generateAccessId(fullName)
        };
    });

    // 4. Detect duplicate IDs inside the uploaded CSV
    const seenIds = new Map();
    const duplicates = [];

    for (const participant of participants) {

        const previousName = seenIds.get(participant.accessId);

        if (previousName !== undefined) {
            duplicates.push(
                `"${previousName}" and "${participant.fullName}"`
            );
        } else {
            seenIds.set(
                participant.accessId,
                participant.fullName
            );
        }
    }

    if (duplicates.length > 0) {
        throw new Error(
            "Duplicate Mission Access IDs detected: " +
            duplicates.join(", ")
        );
    }

    // 5. Prepare database statements
    const findEvent = db.prepare(`
        SELECT id, status
        FROM events
        WHERE id = ?
    `);

    const findExistingId = db.prepare(`
        SELECT ep.access_id, p.full_name
        FROM event_participants ep
        JOIN participants p ON p.id = ep.participant_id
        WHERE ep.event_id = ?
        AND ep.access_id = ?
    `);

    const insertParticipant = db.prepare(`
        INSERT INTO participants (id, full_name)
        VALUES (?, ?)
    `);

    const insertEventParticipant = db.prepare(`
        INSERT INTO event_participants
        (id, event_id, participant_id, access_id)
        VALUES (?, ?, ?, ?)
    `);

    // 6. Register everyone in one transaction
    const saveParticipants = db.transaction(() => {

        const event = findEvent.get(EVENT_ID);

        if (!event) {
            throw new Error("THE LAST SIGNAL event was not found.");
        }

        if (event.status !== "DRAFT") {
            throw new Error(
                "Participants can only be imported before the event starts."
            );
        }

        // Check existing IDs before inserting anyone
        const existingDuplicates = [];

        for (const participant of participants) {

            const existing = findExistingId.get(
                EVENT_ID,
                participant.accessId
            );

            if (existing) {
                existingDuplicates.push(
                    `"${participant.fullName}" conflicts with existing participant "${existing.full_name}"`
                );
            }
        }

        if (existingDuplicates.length > 0) {
            throw new Error(
                "Existing Mission Access ID conflicts: " +
                existingDuplicates.join("; ")
            );
        }

        // Only now do we insert the participants
        for (const participant of participants) {

            const participantId = randomUUID();
            const eventParticipantId = randomUUID();

            insertParticipant.run(
                participantId,
                participant.fullName
            );

            insertEventParticipant.run(
                eventParticipantId,
                EVENT_ID,
                participantId,
                participant.accessId
            );
        }

        return participants.length;
    });

    return saveParticipants();
}

module.exports = {
    importParticipants,
    generateAccessId
};
