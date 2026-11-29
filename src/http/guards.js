import { DomainError } from '../domain/errors.js';

// Authentication = WHO are you?   Authorization = what are you ALLOWED to do?
// requireUser answers the first question; requireRole (and the ownership checks in the
// services) answer the second. Both run on the SERVER: hiding a button in the page is
// never a security check.
export function createGuards({ authService }) {
  // "Authorization: Bearer <token>" -> the token, or null.
  function bearerToken(req) {
    const header = req.headers.authorization;
    const match = typeof header === 'string' ? /^Bearer\s+(\S+)$/i.exec(header) : null;
    return match ? match[1] : null;
  }

  // A logged-in user, or UNAUTHENTICATED (401).
  async function requireUser(req) {
    const token = bearerToken(req);
    if (!token) throw new DomainError('UNAUTHENTICATED', 'Log in to continue');
    return authService.authenticate(token);
  }

  // For public pages that look a little different when you are logged in.
  // A missing or bad token just means "anonymous" there.
  async function optionalUser(req) {
    try {
      return await requireUser(req);
    } catch {
      return undefined;
    }
  }

  // The right kind of account, or FORBIDDEN (403).
  function requireRole(user, ...roles) {
    if (!roles.includes(user.role)) {
      throw new DomainError('FORBIDDEN', `This action is only for ${roles.join(' or ')} accounts`);
    }
    return user;
  }

  return { requireUser, optionalUser, requireRole };
}
