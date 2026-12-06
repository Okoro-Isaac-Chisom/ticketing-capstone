# Event Ticketing and Booking

[![Tests](https://github.com/Okoro-Isaac-Chisom/ticketing-capstone/actions/workflows/ci.yml/badge.svg)](https://github.com/Okoro-Isaac-Chisom/ticketing-capstone/actions/workflows/ci.yml)

**Organizers publish events. Attendees buy tickets. Staff check people in with QR codes.**

A full-stack ticketing platform built as a course capstone: a website (plain HTML, CSS and JavaScript), a JavaScript API on
Node.js, and a SQLite database. Payments are simulated: no real money moves. It has **no outside packages**.

It is built around three hard problems and solves each one:

| Problem | The solution |
|---|---|
| **Overselling:** 50 people press Buy for the last ticket | One atomic database update takes the seats or fails (`docs/overselling.md`) |
| **Refunds:** the amount depends on how close the event is, and seats are released once | A pure refund policy, plus compare-and-set so only one request refunds (`docs/refunds-and-waitlist.md`) |
| **Waitlists:** the longest-waiting person is offered a freed seat, for a limited time | Offers really hold the seats and pass on in order when they expire (`docs/refunds-and-waitlist.md`) |

## Run it

You need **Node.js 22.13 or newer** (`node --version`) and Git. Nothing to install.

```powershell
git clone https://github.com/Okoro-Isaac-Chisom/ticketing-capstone.git
cd ticketing-capstone
npm run seed     # adds a few sample events (once)
npm start        # http://localhost:3000
```

| Command | What it does |
|---|---|
| `npm start` | Runs the website and API on port 3000 |
| `npm test` | Runs every automated test |
| `npm run seed` | Adds sample events to an empty database |
| `npm run api-demo` | Walks through the API (start the server first, in another terminal) |
| `npm run oversell` | Shows 50 people buying the last ticket: broken version, then fixed |
| `npm run demo` | The Build 1 terminal demo (domain rules only) |
| `npm run benchmark` | `Array.find` against `Map.get` |

### Settings (environment variables)

See `.env.example`. In development nothing is required: secrets are made on first run and kept in `data/dev-secrets.json`
(not in Git). **In production (`NODE_ENV=production`) `TOKEN_SECRET` and `TICKET_SECRET` are required** and the server will not start without them.

## Try it in the browser

1. **Organizer:** open `http://localhost:3000`, **Log in**, create an account as *Run events (organizer)*. On **My events**
   create an event, add a ticket tier, **Publish**. Under *Door staff* you can assign a staff account.
2. **Door staff:** sign up (in a private window) as *Check tickets at the door (staff)*. The organizer assigns that email to the event.
3. **Attendee:** sign up as *Buy tickets (attendee)*, open the event, book, pay with the *test card that works*,
   then open **My tickets** to see the **QR code**.
4. **At the door:** the staff account opens **Check in**, picks the event, and pastes the ticket code (or scans the QR).
   First scan: **ADMITTED**. Second scan: **ALREADY USED**, with the time.

A step-by-step demo with talking points is in `docs/demo-script.md`.

## How it is organized

```
public/          the website: pages, scripts, styles       (docs/frontend.md)
src/http/        routes, security headers, the server
src/services/    use cases: booking, waitlist, check-in...
src/domain/      the rules: pure functions, no I/O          (state machine, refund policy)
src/repositories/ the only code that knows how data is stored (memory and SQLite)
src/db/          SQLite schema and upgrades
src/lib/         passwords, tokens, tickets, clock, rate limits, mock payments
src/jobs/        the maintenance job (expiring bookings and offers)
test/            automated tests
docs/            design notes, API examples, security checklist
```

Layers only call downwards (`docs/architecture.md`). Services receive their repository, payment gateway and **clock** as arguments,
so tests can swap them and move time to the exact millisecond.

## Documents

| | |
|---|---|
| `docs/architecture.md` | Layers, data model, the booking life cycle |
| `docs/api-examples.md` | Every API call with `curl` examples and error codes |
| `docs/security-checklist.md` | What we protect and how; known gaps |
| `docs/security.md` | Login and role design |
| `docs/refunds-and-waitlist.md` | Refund policy, expiry, the waitlist |
| `docs/overselling.md` | The last-ticket problem |
| `docs/frontend.md` | The website |
| `docs/third-party.md` | The one vendored file (QR encoder) and its licence |
| `docs/demo-script.md` | A demo you can follow |
| `docs/ai-log.md` | What the AI got wrong in each build, and what I changed |

## Tests and CI

`npm test` runs the whole suite (unit, API, concurrency and security tests). GitHub runs it on every push and pull request
(`.github/workflows/ci.yml`); a failing test shows as a red cross and blocks the merge.

## Known gaps

HTTPS, per-account login limits, token revocation and password reset are not done. The full list is at the bottom of
`docs/security-checklist.md`.
