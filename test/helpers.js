import {
  createStore, createEvent, addTier, publishEvent,
} from '../src/domain/inventory.js';
import { signToken } from '../src/lib/token.js';
import { newId } from '../src/domain/ids.js';

// Tests use one fixed secret so they can sign their own tokens.
export const TEST_SECRET = 'test-secret-test-secret-test-secret-0123456789';

// Put a user straight into a repository (this skips slow password hashing) and sign a
// token for them. The signup/login tests use the real endpoints instead.
export async function makeUser(repo, { name = 'Test User', role = 'attendee', email, now = Date.now, ttlSeconds = 3600 } = {}) {
  const id = newId();
  const user = await repo.insertUser({
    id, name, email: email ?? `${id}@example.com`, role,
    passwordHash: 'not-a-real-hash', createdAt: new Date().toISOString(),
  });
  return { user, token: signToken({ sub: id, role }, { secret: TEST_SECRET, ttlSeconds, now }) };
}

// Build a published event with one tier. Used by many tests.
export function makePublishedEvent(store, overrides = {}, tier = {}) {
  const event = createEvent(store, {
    title: 'Lagos Tech Meetup', city: 'Lagos', venue: 'Landmark', startsAt: '2026-12-05T17:00:00Z',
    ...overrides,
  });
  const t = addTier(store, event.id, { name: 'General', priceCents: 500000, capacity: 3, ...tier });
  publishEvent(store, event.id);
  return { event, tier: t };
}

// Assert that a function throws a DomainError with the given code.
export function codeOf(fn) {
  try { fn(); } catch (err) { return err.code; }
  return null; // nothing was thrown
}

export { createStore };
