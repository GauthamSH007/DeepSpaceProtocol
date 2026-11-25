# THE LAST SIGNAL

THE LAST SIGNAL is an eight-level, space-themed ECE challenge game. Participants join with an organiser-issued Mission Access ID, solve challenges in sequence, and receive a server-recorded active completion time. Mission Control manages the event and participant roster and provides live progress and leaderboard updates.

## Requirements

- Node.js 20 or later
- npm

The application uses Express 5, SQLite through `better-sqlite3`, `csv-parse` for roster imports, `multer` for CSV uploads, and `dotenv` for local configuration. The browser client is plain HTML, CSS, and JavaScript; no frontend build step is required.

## Install

From the application directory:

```powershell
cd thelastsignal
npm install
```

## Configure the organiser password

Create the local environment file and generate a password hash:

```powershell
Copy-Item .env.example .env
node setupAdmin_pw.js
```

Choose a strong organiser password when prompted. The setup script stores a salted scrypt hash in `.env`; it does not store the plain password. Keep `.env` private and do not commit it. `PORT` defaults to `3000`.

## Initialize a new database

The SQLite file is `database/lastsignal.db`. On first start, the application creates its schema. For a **new installation only**, seed the eight challenge records and create the event in order:

```powershell
node database/seed.js
node database/seed-event.js
```

These commands use `INSERT OR IGNORE`; they do not reset an existing event or remove participant records. Do not run reset scripts or manually change event state to prepare an existing database. Back up an existing database before any planned data migration.

## Start the application

```powershell
npm start
```

For development with Node's watch mode:

```powershell
npm run dev
```

Open `http://localhost:3000/` for Mission Access. Organisers use `http://localhost:3000/admin`.

## Participant workflow

Organisers import their roster as a CSV with a `full_name` header while the event is in `DRAFT`. Each participant's Mission Access ID is based on their name with whitespace removed and letters lowercased; share that ID with the participant. When the event is `ACTIVE`, the participant enters the ID, receives the current challenge from the server, and submits answers in order. The browser restores an existing attempt from its secure session cookie after refresh. Accepted answers remain server-side.

## Mission Control workflow

Sign in at `/admin` with the configured organiser password. The dashboard shows event status, roster and progress counts, participant progress, and the leaderboard. It supports CSV import and reset while the event is `DRAFT`, start while `DRAFT`, pause or manual end while `ACTIVE`, and resume or manual end while `PAUSED`. Reset is unavailable outside `DRAFT`. The dashboard and participant pages receive event and progress updates through Server-Sent Events.

The event pauses participant submissions while `PAUSED`; pause time is excluded from recorded active completion duration. The event ends automatically only after every registered participant has completed all eight challenges. The leaderboard sorts by shortest active duration and then by the server-recorded completion timestamp.

## Tests

Run the isolated suite:

```powershell
npm test
```

The test runner creates and seeds a temporary SQLite database, uses a temporary organiser credential, starts the app on an available local port, runs the admin, participant import, Phase 6, Phase 7, and frontend/API integration checks, then removes the temporary database after a successful run. The real `database/lastsignal.db` is not used by the test suite.

The integration suite verifies HTTP pages and API behavior. It does not automate a real browser; visual layout, keyboard use, responsive behavior, browser console output, and actual SSE notifications should also be checked manually in a browser before an event.
