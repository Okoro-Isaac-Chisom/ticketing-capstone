// Code never calls Date.now() directly where time matters. It asks a CLOCK, so tests can
// control "now": jump forward a day, an hour or one millisecond, and nothing else changes.
export const systemClock = { now: () => Date.now() };

// A clock that only moves when you tell it to (for tests).
export function createFakeClock(startMs = Date.parse('2026-11-20T00:00:00Z')) {
  let current = startMs;
  return {
    now: () => current,
    advance(ms) { current += ms; return current; },
    set(ms) { current = ms; return current; },
  };
}
