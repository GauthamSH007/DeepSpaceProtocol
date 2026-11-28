# THE LAST SIGNAL

THE LAST SIGNAL is an eight-level ECE challenge event platform built with Node.js, Express, and SQLite. Participants enter an organiser-issued Mission Access ID and complete the challenges in sequence. Mission Control handles organiser authentication, registration imports, event state, progress reports, the leaderboard, and live event notifications.

## Install and run

Requirements: Node.js 20+ and npm.

```powershell
cd C:\dev\DeepSpaceProtocol\thelastsignal
npm install
Copy-Item .env.example .env
node setupAdmin_pw.js
npm start
```

`setupAdmin_pw.js` prompts for an organiser password and stores a salted scrypt hash in `.env`. Keep `.env` private. The server uses port 3000 by default; set `PORT` in `.env` to override it. For development, run `npm run dev`.

The application creates the SQLite schema at `database/lastsignal.db` when it starts. For a **new installation only**, create the eight challenge records and initial event with:

```powershell
node database/seed.js
node database/seed-event.js
```

Those seed commands are not a reset procedure. Do not use them to change an existing event's state or replace its participant data.

Open `http://localhost:3000/` for participants and `http://localhost:3000/admin` for Mission Control.

## Recovery of a manual event end

Mission Control can reopen an event only when it is `ENDED` and the latest event-history entry is a manual `END` recorded by an `ADMIN`. Recovery changes the status directly to `ACTIVE`, appends a distinct `REOPEN` / `ADMIN` history record, and preserves participant registrations, attempts, submissions, completion times, and durations. Existing unfinished attempts continue from their saved level. Completed attempts remain completed.

An event automatically ended by the system after all registered participants finish is terminal and cannot be reopened. A manual end can be reopened repeatedly, including after a later manual end.

### Existing database migration

The current schema permits `REOPEN` and `RESET` in `event_state_history`. Existing databases may have an older CHECK constraint that permits neither or only `REOPEN`, so run the migration once before deploying event recovery/reset. The migration rebuilds only `event_state_history` inside a SQLite transaction, preserves every row and ID, the AUTOINCREMENT high-water mark, indexes, and foreign key, and is safe to run more than once.

**Production backup recommendation:** stop every application instance that can write to the database, then make a consistent SQLite backup and verify the backup file before migration. Use SQLite's online backup API rather than copying only the main `.db` file while WAL writes may be active. Keep the backup outside the deployment's cleanup paths.

After the backup, from this project directory, pass the intended database path explicitly:

```powershell
node database/migrate-reopen-action.js database/lastsignal.db
```

The migration has no environment-variable or production-database default; it refuses to run without an explicit path. **The production migration was not executed as part of this implementation.** Test coverage runs it only against a fresh temporary legacy-schema database.

## Event and timer behavior

- `DRAFT`: import participants, reset participants, or use RESET EVENT before starting.
- `ACTIVE`: participants may join, resume, and submit; organisers may pause or manually end.
- `PAUSED`: submissions are blocked and the timer freezes; organisers may resume or manually end.
- `ENDED`: submissions are blocked. A latest manual organiser `END` can be recovered; a system `END` cannot.

### RESET EVENT

RESET EVENT is separate from recovery. After explicit confirmation, the authenticated organiser can reset an event from DRAFT, ACTIVE, PAUSED, or ENDED. The operation is one SQLite transaction: it preserves registrations, participant identities, and Mission Access IDs; deletes this event's submissions and attempts; sets the event back to DRAFT; clears `started_at`, `paused_at`, `ended_at`, and winner state; and appends `RESET` / `ADMIN` to the audit history. It also preserves the event record and name, challenge assignments/content/accepted answers, organiser credentials, other events, and all previous history. Deleting attempts invalidates every participant token for the previous run. Connected participants receive a reset warning; participants with an old cookie see the same warning when refreshing or reconnecting. Use RESET PARTICIPANTS separately when registrations and their associated attempts and submissions must all be removed.

### Participant navigation and timer

Challenge history entries are display requests only. `/api/participant/session?level=N` authenticates the participant and clamps requests to the highest level unlocked in the saved attempt. Browser Back/Forward does not create attempts or submissions. The server calculates active time from the participant's persisted attempt start and event history; PAUSE/RESUME and manual END/REOPEN intervals are excluded. SQLite's timezone-naive `CURRENT_TIMESTAMP` values are interpreted as UTC when combined with ISO timestamps, avoiding host-local timezone offsets. The display is `HH:MM:SS` and refreshes from server duration snapshots after lifecycle notifications.

Completion time is calculated from server timestamps. Both `PAUSE`→`RESUME` intervals and manual `END`→`REOPEN` intervals are excluded. For example, a participant active from 10:00–10:10, held by a manual end from 10:10–10:30, and finishing at 10:40 records 20 minutes of active time. A participant who completed before the end keeps their original recorded duration. The leaderboard remains ordered by `duration_seconds ASC`, then `completed_at ASC`.

## Organiser workflow

Sign in at `/admin`. Choose and import a CSV with a `full_name` header while the event is in `DRAFT`. Mission Control displays the event state, counts, participant progress, and leaderboard; it supports start, pause, resume, manual end, recovery when eligible, Open Report, participant-only reset, and RESET EVENT. Manual end, recovery, and full event reset require explicit confirmation. The dashboard and participant page receive state changes through Server-Sent Events.

## Tests

Run the full isolated suite:

```powershell
npm test
```

The runner creates a fresh temporary database, seeds only that database, creates a throwaway organiser credential, starts a test server on a temporary port, and removes the temporary database after a successful run. It includes the existing admin, import/reset, Phase 6, Phase 7, frontend/API, participant/admin UI behavior, event-recovery/reset, and legacy-schema migration tests. It does not read `.env`, start the production server, or use any existing database file.

Automated checks exercise HTTP and SSE behavior. Before a live event, manually check the pages in a browser for responsive layout, keyboard access, browser-console errors, and visible pause/end/reopen notifications.
