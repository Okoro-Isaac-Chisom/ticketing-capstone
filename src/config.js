import { randomBytes } from 'node:crypto';

// Settings come from environment variables, with safe defaults.
//   PORT=4000 npm start        -> listens on 4000
//   DB_PATH=data/other.db      -> uses a different database file
//   TOKEN_SECRET=<32+ chars>   -> the key that signs login tokens
// Never put secrets in this file or commit them to Git.
export function loadConfig(env = process.env) {
  const port = env.PORT === undefined || env.PORT === '' ? 3000 : Number(env.PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`PORT must be a whole number from 0 to 65535 (got "${env.PORT}")`);
  }
  const dbPath = env.DB_PATH && env.DB_PATH.trim() !== '' ? env.DB_PATH : 'data/ticketing.db';

  const given = env.TOKEN_SECRET?.trim();
  if (given && given.length < 32) throw new Error('TOKEN_SECRET must be at least 32 characters');
  // No secret given: make a random one for this run. It is safe, but every login stops
  // working when the server restarts (tokens signed with the old secret fail).
  const tokenSecret = given || randomBytes(32).toString('base64url');

  return { port, dbPath, tokenSecret, secretWasGenerated: !given };
}
