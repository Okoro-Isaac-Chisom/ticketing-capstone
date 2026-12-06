import { fileURLToPath } from 'node:url';
import { createApp } from './http/app.js';
import { loadConfig } from './config.js';
import { createRateLimiter } from './lib/rateLimit.js';
import { openDatabase } from './db/connection.js';
import { createSqliteRepository } from './repositories/sqlite.js';

// A configuration mistake (a missing secret, a bad PORT) stops the server with ONE clear line, not a stack trace.
let config;
try {
  config = loadConfig(process.env, { devSecretsFile: 'data/dev-secrets.json' });
} catch (err) {
  console.error(`Cannot start: ${err.message}`);
  process.exit(1);
}
const { port, dbPath, tokenSecret, ticketSecret, secretWasGenerated, holdSeconds, offerSeconds } = config;
// public/ sits next to src/, whatever folder the command is run from.
const publicDir = fileURLToPath(new URL('../public', import.meta.url));

// Data now lives in a file, so it survives a restart.
const repo = createSqliteRepository(openDatabase(dbPath));
// Per IP address: slow down password guessing, mass signups and ticket-code guessing.
const rateLimits = {
  login: createRateLimiter({ windowMs: 15 * 60_000, max: 10 }),    // 10 login attempts per 15 minutes
  signup: createRateLimiter({ windowMs: 60 * 60_000, max: 20 }),   // 20 signups per hour
  checkin: createRateLimiter({ windowMs: 60_000, max: 300 }),      // 300 scans per minute (a busy door)
};

const server = createApp({ publicDir, repo, tokenSecret, ticketSecret, holdSeconds, offerSeconds, rateLimits });

// Every 30 seconds: cancel unpaid bookings whose hold ran out, and pass on unaccepted waitlist offers.
const stopMaintenance = server.services.maintenance.start(30_000);

if (secretWasGenerated) {
  console.warn('TOKEN_SECRET / TICKET_SECRET are not set: using the development secrets in data/dev-secrets.json (not in Git). Set both as environment variables in production.');
}

server.listen(port, () => {
  console.log(`Server running at http://localhost:${port} (database: ${dbPath})`);
});

// Ctrl+C: stop accepting requests, then close the database cleanly.
process.on('SIGINT', () => {
  stopMaintenance();
  server.close(() => {
    repo.close();
    process.exit(0);
  });
});
