// A simple fixed-window rate limiter: at most `max` attempts per key in each `windowMs`.
// Used per IP address on login, signup and check-in, so a script cannot try thousands of
// passwords or ticket codes a minute.
export function createRateLimiter({ windowMs, max, now = Date.now, maxKeys = 10_000 }) {
  const windows = new Map(); // key -> { count, resetAt }

  // Forget windows that have ended, so memory cannot grow without limit.
  function prune() {
    const t = now();
    for (const [key, w] of windows) if (w.resetAt <= t) windows.delete(key);
    // Still too many (a flood of different keys)? Drop the oldest ones.
    for (const key of windows.keys()) {
      if (windows.size <= maxKeys) break;
      windows.delete(key);
    }
  }

  return {
    // Count one attempt for `key`. { allowed, remaining, retryAfterSeconds }
    check(key) {
      const t = now();
      let w = windows.get(key);
      if (!w || w.resetAt <= t) {
        if (windows.size >= maxKeys) prune();
        w = { count: 0, resetAt: t + windowMs };
        windows.set(key, w);
      }
      w.count += 1;
      const allowed = w.count <= max;
      return { allowed, remaining: Math.max(0, max - w.count), retryAfterSeconds: Math.max(1, Math.ceil((w.resetAt - t) / 1000)) };
    },
    get size() { return windows.size; },
    prune,
  };
}
