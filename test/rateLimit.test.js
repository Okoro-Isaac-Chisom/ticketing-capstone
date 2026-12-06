import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createRateLimiter } from '../src/lib/rateLimit.js';
import { createFakeClock } from '../src/lib/clock.js';
import { createApp } from '../src/http/app.js';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { TEST_SECRET, makeUser } from './helpers.js';

const publicDir = fileURLToPath(new URL('../public', import.meta.url));

describe('rate limiter', () => {
  test('allows `max` attempts in a window, then refuses, and counts down the wait', () => {
    const clock = createFakeClock(0);
    const limiter = createRateLimiter({ windowMs: 60_000, max: 3, now: clock.now });
    assert.deepEqual([limiter.check('ip').allowed, limiter.check('ip').allowed, limiter.check('ip').allowed], [true, true, true]);
    const blocked = limiter.check('ip');
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.retryAfterSeconds, 60);
    clock.advance(45_000);
    assert.equal(limiter.check('ip').retryAfterSeconds, 15);
  });
  test('the window ends and the counter starts again (to the millisecond)', () => {
    const clock = createFakeClock(0);
    const limiter = createRateLimiter({ windowMs: 1000, max: 1, now: clock.now });
    assert.equal(limiter.check('ip').allowed, true);
    clock.advance(999);
    assert.equal(limiter.check('ip').allowed, false);
    clock.advance(1);
    assert.equal(limiter.check('ip').allowed, true);
  });
  test('each key (each IP address) has its own counter', () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 1, now: () => 0 });
    assert.equal(limiter.check('a').allowed, true);
    assert.equal(limiter.check('a').allowed, false);
    assert.equal(limiter.check('b').allowed, true);
  });
  test('remaining counts down to 0, never below', () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 2, now: () => 0 });
    assert.deepEqual([limiter.check('k').remaining, limiter.check('k').remaining, limiter.check('k').remaining], [1, 0, 0]);
  });
  test('memory stays bounded: ended windows are pruned and a flood of keys is capped', () => {
    const clock = createFakeClock(0);
    const limiter = createRateLimiter({ windowMs: 1000, max: 5, now: clock.now, maxKeys: 100 });
    for (let i = 0; i < 1000; i += 1) limiter.check(`ip-${i}`);
    assert.ok(limiter.size <= 101, `size was ${limiter.size}`);
    clock.advance(1001);
    limiter.prune();
    assert.equal(limiter.size, 0);
  });
});

describe('rate limits over HTTP', () => {
  let server; let base; let repo; let clock; let limiters;
  before(async () => {
    repo = createMemoryRepository();
    clock = createFakeClock(Date.parse('2026-11-20T00:00:00Z'));
    limiters = {
      login: createRateLimiter({ windowMs: 15 * 60_000, max: 3, now: clock.now }),
      signup: createRateLimiter({ windowMs: 60_000, max: 2, now: clock.now }),
      checkin: createRateLimiter({ windowMs: 60_000, max: 2, now: clock.now }),
    };
    server = createApp({ publicDir, repo, tokenSecret: TEST_SECRET, clock, rateLimits: limiters, logger: { error() {} } });
    await new Promise((resolve) => server.listen(0, resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => new Promise((resolve) => server.close(resolve)));

  const post = (p, body, token) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });

  test('login: the 4th attempt in 15 minutes is 429 with Retry-After (even with the RIGHT password)', async () => {
    await post('/api/auth/signup', { name: 'Ada', email: 'ada@example.com', password: 'password-123' });
    for (let i = 0; i < 3; i += 1) assert.equal((await post('/api/auth/login', { email: 'ada@example.com', password: 'wrong-password' })).status, 401);
    const blocked = await post('/api/auth/login', { email: 'ada@example.com', password: 'password-123' });
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);
    const body = await blocked.json();
    assert.deepEqual(Object.keys(body), ['error']);
    assert.equal(body.error.code, 'RATE_LIMITED');
    assert.match(body.error.message, /wait \d+ seconds/);
  });

  test('after the window the person can try again', async () => {
    clock.advance(15 * 60_000 + 1);
    assert.equal((await post('/api/auth/login', { email: 'ada@example.com', password: 'password-123' })).status, 200);
  });

  test('signup is limited separately, and other routes are not limited at all', async () => {
    assert.equal((await post('/api/auth/signup', { name: 'B', email: 'b@example.com', password: 'password-123' })).status, 201);
    assert.equal((await post('/api/auth/signup', { name: 'C', email: 'c@example.com', password: 'password-123' })).status, 201);
    assert.equal((await post('/api/auth/signup', { name: 'D', email: 'd@example.com', password: 'password-123' })).status, 429); // the 3rd in a minute
    for (let i = 0; i < 10; i += 1) assert.equal((await fetch(`${base}/health`)).status, 200);
  });

  test('check-in is limited too (a script cannot try thousands of ticket codes)', async () => {
    const staff = await makeUser(repo, { role: 'staff', now: clock.now, ttlSeconds: 3600 });
    const statuses = [];
    for (let i = 0; i < 4; i += 1) statuses.push((await post('/api/checkin', { eventId: 'e1', code: 'TK1.x.y' }, staff.token)).status);
    assert.deepEqual(statuses, [403, 403, 429, 429]); // the first two reach the check (and are refused there), the rest never do
  });
});
