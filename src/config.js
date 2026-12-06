import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Settings come from environment variables, with safe defaults.
//   PORT=4000 npm start        -> listens on 4000
//   DB_PATH=data/other.db      -> uses a different database file
//   TOKEN_SECRET=<32+ chars>   -> the key that signs LOGIN tokens
//   TICKET_SECRET=<32+ chars>  -> a DIFFERENT key that signs ticket QR codes
//   NODE_ENV=production        -> both secrets become REQUIRED (no fallback)
//   HOLD_SECONDS=600           -> how long an unpaid booking holds its seats
//   OFFER_SECONDS=900          -> how long a waitlist offer lasts
// Never put secrets in this file or commit them to Git (see .env.example).
const MIN_SECRET = 32;
const SECRET_NAMES = ['TOKEN_SECRET', 'TICKET_SECRET'];

// Where does each secret come from?
//   1. the environment variable (always wins)
//   2. in production: nowhere. Missing is an ERROR, so we never run with a guessable secret.
//   3. in development: a file that is NOT in Git (data/dev-secrets.json), made on first run, so
//      tickets and logins survive restarts. (Tests pass no file, so they get random secrets.)
function loadSecrets(env, devSecretsFile) {
  const production = env.NODE_ENV === 'production';
  let stored = {};
  let storedChanged = false;
  if (!production && devSecretsFile && existsSync(devSecretsFile)) {
    try { stored = JSON.parse(readFileSync(devSecretsFile, 'utf8')) ?? {}; } catch { stored = {}; }
  }

  const secrets = {};
  const fromEnv = {};
  for (const name of SECRET_NAMES) {
    const given = env[name]?.trim();
    if (given) {
      if (given.length < MIN_SECRET) throw new Error(`${name} must be at least ${MIN_SECRET} characters`);
      secrets[name] = given;
      fromEnv[name] = true;
    } else if (production) {
      throw new Error(`${name} is required when NODE_ENV=production (see .env.example)`);
    } else if (typeof stored[name] === 'string' && stored[name].length >= MIN_SECRET) {
      secrets[name] = stored[name];
    } else {
      secrets[name] = randomBytes(32).toString('base64url');
      stored[name] = secrets[name];
      storedChanged = true;
    }
  }
  if (secrets.TOKEN_SECRET === secrets.TICKET_SECRET) {
    throw new Error('TOKEN_SECRET and TICKET_SECRET must be different, so a login token can never pass as a ticket');
  }
  if (storedChanged && devSecretsFile) {
    mkdirSync(path.dirname(devSecretsFile), { recursive: true });
    writeFileSync(devSecretsFile, JSON.stringify(stored, null, 2), { mode: 0o600 }); // readable by you only
  }
  return { secrets, usingDevSecrets: SECRET_NAMES.some((name) => !fromEnv[name]) };
}

export function loadConfig(env = process.env, { devSecretsFile } = {}) {
  const port = env.PORT === undefined || env.PORT === '' ? 3000 : Number(env.PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`PORT must be a whole number from 0 to 65535 (got "${env.PORT}")`);
  }
  const dbPath = env.DB_PATH && env.DB_PATH.trim() !== '' ? env.DB_PATH : 'data/ticketing.db';
  const { secrets, usingDevSecrets } = loadSecrets(env, devSecretsFile);

  // How long an unpaid booking holds its seats, and how long a waitlist offer lasts (in seconds).
  const seconds = (name, fallback) => {
    const value = env[name] === undefined || env[name] === '' ? fallback : Number(env[name]);
    if (!Number.isInteger(value) || value < 1 || value > 86_400) throw new Error(`${name} must be a whole number of seconds from 1 to 86400`);
    return value;
  };

  return {
    port, dbPath,
    tokenSecret: secrets.TOKEN_SECRET,
    ticketSecret: secrets.TICKET_SECRET,
    secretWasGenerated: usingDevSecrets, // true when a secret did not come from the environment
    holdSeconds: seconds('HOLD_SECONDS', 600),
    offerSeconds: seconds('OFFER_SECONDS', 900),
  };
}
