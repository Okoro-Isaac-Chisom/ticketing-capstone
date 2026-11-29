import { DomainError } from '../domain/errors.js';
import { newId } from '../domain/ids.js';
import { requireText } from '../domain/validation.js';
import { hashPassword, verifyPassword, verifyAgainstDecoy } from '../lib/password.js';
import { signToken, verifyToken } from '../lib/token.js';

export const ROLES = ['attendee', 'organizer', 'staff'];
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 128; // a cap, so nobody can make us hash a gigabyte

// One message for BOTH "unknown email" and "wrong password", so an attacker cannot
// use the login form to find out which emails have accounts.
const BAD_LOGIN = 'Email or password is incorrect';

// Sign up, log in, and turn a token back into a user.
export function createAuthService({ repo, tokenSecret, now = Date.now, tokenTtlSeconds = 7200 }) {
  // What we send to clients: NEVER the password or its hash.
  const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email, role: u.role });
  const issueToken = (u) => signToken({ sub: u.id, role: u.role }, { secret: tokenSecret, ttlSeconds: tokenTtlSeconds, now });

  function cleanEmail(email) {
    if (typeof email !== 'string' || email.length > 254 || !EMAIL_PATTERN.test(email.trim())) {
      throw new DomainError('VALIDATION', 'Enter a valid email address');
    }
    return email.trim().toLowerCase(); // "Ada@X.com" and "ada@x.com" are the same account
  }

  return {
    async signup({ name, email, password, role = 'attendee' } = {}) {
      name = requireText(name, 'name');
      if (name.length > 100) throw new DomainError('VALIDATION', 'name must be at most 100 characters');
      email = cleanEmail(email);
      if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) {
        throw new DomainError('VALIDATION', `Password must be ${MIN_PASSWORD} to ${MAX_PASSWORD} characters`);
      }
      if (!ROLES.includes(role)) throw new DomainError('VALIDATION', `role must be one of: ${ROLES.join(', ')}`);

      const user = await repo.insertUser({
        id: newId(), name, email, role,
        passwordHash: await hashPassword(password),
        createdAt: new Date().toISOString(),
      }); // throws EMAIL_TAKEN if the email exists
      return { token: issueToken(user), user: publicUser(user) };
    },

    async login({ email, password } = {}) {
      if (typeof email !== 'string' || typeof password !== 'string') {
        throw new DomainError('VALIDATION', 'Email and password are required');
      }
      const user = await repo.getUserByEmail(email.trim().toLowerCase());
      // For an unknown email we still do the slow hashing work (see password.js).
      const ok = user ? await verifyPassword(password, user.passwordHash) : await verifyAgainstDecoy(password);
      if (!user || !ok) throw new DomainError('INVALID_CREDENTIALS', BAD_LOGIN);
      return { token: issueToken(user), user: publicUser(user) };
    },

    // Token -> the CURRENT user from the database (so role changes and deleted users count at once).
    async authenticate(token) {
      const claims = verifyToken(token, { secret: tokenSecret, now });
      const user = await repo.getUserById(claims.sub);
      if (!user) throw new DomainError('UNAUTHENTICATED', 'Your session is not valid. Please log in again.');
      return publicUser(user);
    },
  };
}
