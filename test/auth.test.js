import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hashPassword, verifyPassword } from '../src/lib/password.js';
import { signToken, verifyToken } from '../src/lib/token.js';
import { createApp } from '../src/http/app.js';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { openDatabase } from '../src/db/connection.js';
import { loadConfig } from '../src/config.js';
import { TEST_SECRET, makeUser, codeOf } from './helpers.js';

const publicDir = fileURLToPath(new URL('../public', import.meta.url));
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');

// ---------- passwords ----------
describe('password hashing', () => {
  test('the same password gives different hashes (random salt) and never contains the password', async () => {
    const a = await hashPassword('correct horse battery');
    const b = await hashPassword('correct horse battery');
    assert.notEqual(a, b);
    assert.ok(a.startsWith('scrypt$'));
    assert.ok(!a.includes('correct'));
  });
  test('verifies the right password and refuses a wrong one', async () => {
    const hash = await hashPassword('s3cret-pass');
    assert.equal(await verifyPassword('s3cret-pass', hash), true);
    assert.equal(await verifyPassword('s3cret-pasS', hash), false);
    assert.equal(await verifyPassword('', hash), false);
  });
  test('a damaged or odd stored hash is simply "no", never a crash', async () => {
    for (const stored of ['', 'plaintext', 'scrypt$1$2$3', 'scrypt$16384$8$1$abc', null, undefined, 42]) {
      assert.equal(await verifyPassword('anything', stored), false);
    }
    assert.equal(await verifyPassword(undefined, await hashPassword('x1234567')), false);
  });
});

// ---------- tokens ----------
describe('signed tokens', () => {
  const opts = { secret: TEST_SECRET };
  const make = (over = {}) => signToken({ sub: 'user-1', role: 'attendee' }, { ...opts, ttlSeconds: 60, ...over });

  test('a good token returns its claims', () => {
    const claims = verifyToken(make(), opts);
    assert.equal(claims.sub, 'user-1');
    assert.equal(claims.role, 'attendee');
  });
  test('an expired token is refused (and one second before expiry still works)', () => {
    let t = 1_000_000;
    const token = signToken({ sub: 'u', role: 'attendee' }, { ...opts, ttlSeconds: 60, now: () => t });
    t += 59_000;
    assert.equal(verifyToken(token, { ...opts, now: () => t }).sub, 'u');
    t += 1_000;
    assert.equal(codeOf(() => verifyToken(token, { ...opts, now: () => t })), 'UNAUTHENTICATED');
  });
  test('an EDITED payload is refused (a user cannot promote themselves)', () => {
    const [h, , s] = make().split('.');
    const forged = b64({ sub: 'user-1', role: 'organizer', iat: 1, exp: 9_999_999_999 });
    assert.equal(codeOf(() => verifyToken(`${h}.${forged}.${s}`, opts)), 'UNAUTHENTICATED');
  });
  test('an edited signature, a wrong secret and a different secret are refused', () => {
    const token = make();
    assert.equal(codeOf(() => verifyToken(token.slice(0, -2) + 'AA', opts)), 'UNAUTHENTICATED');
    assert.equal(codeOf(() => verifyToken(token, { secret: 'another-secret-another-secret-123456' })), 'UNAUTHENTICATED');
  });
  test('alg "none" and other algorithms are refused, even with a valid-looking signature', () => {
    const payload = b64({ sub: 'user-1', role: 'organizer', iat: 1, exp: 9_999_999_999 });
    const none = `${b64({ alg: 'none', typ: 'JWT' })}.${payload}.`;
    assert.equal(codeOf(() => verifyToken(none, opts)), 'UNAUTHENTICATED');
    // the attacker signs correctly with our secret-less guess but claims a different algorithm
    const h512 = b64({ alg: 'HS512', typ: 'JWT' });
    const sig = createHmac('sha256', TEST_SECRET).update(`${h512}.${payload}`).digest('base64url');
    assert.equal(codeOf(() => verifyToken(`${h512}.${payload}.${sig}`, opts)), 'UNAUTHENTICATED');
    const lower = `${b64({ alg: 'hs256' })}.${payload}.${createHmac('sha256', TEST_SECRET).update(`${b64({ alg: 'hs256' })}.${payload}`).digest('base64url')}`;
    assert.equal(codeOf(() => verifyToken(lower, opts)), 'UNAUTHENTICATED');
  });
  test('garbage of every kind is UNAUTHENTICATED, never a crash', () => {
    for (const junk of ['', 'abc', 'a.b', 'a.b.c', 'a.b.c.d', '...', null, undefined, 42, {}, 'x'.repeat(5000), 'eyJ.eyJ.eyJ']) {
      assert.equal(codeOf(() => verifyToken(junk, opts)), 'UNAUTHENTICATED', String(junk).slice(0, 20));
    }
  });
  test('a validly signed token with no sub or no exp is refused', () => {
    const header = b64({ alg: 'HS256', typ: 'JWT' });
    for (const claims of [{ role: 'attendee', exp: 9_999_999_999 }, { sub: 'u', role: 'attendee' }, { sub: 7, exp: 9_999_999_999 }]) {
      const p = b64(claims);
      const sig = createHmac('sha256', TEST_SECRET).update(`${header}.${p}`).digest('base64url');
      assert.equal(codeOf(() => verifyToken(`${header}.${p}.${sig}`, opts)), 'UNAUTHENTICATED');
    }
  });
  test('a missing or tiny secret is a programming error', () => {
    assert.throws(() => signToken({ sub: 'u' }, { secret: '', ttlSeconds: 1 }), TypeError);
    assert.throws(() => verifyToken('a.b.c', { secret: 'short' }), TypeError);
  });
});

test('config: secrets must be long enough, and random ones are made when missing (development only)', () => {
  assert.throws(() => loadConfig({ TOKEN_SECRET: 'too-short' }));
  assert.throws(() => loadConfig({ TICKET_SECRET: 'too-short' }));
  const generated = loadConfig({});
  assert.equal(generated.secretWasGenerated, true);
  assert.ok(generated.tokenSecret.length >= 32 && generated.ticketSecret.length >= 32);
  assert.notEqual(loadConfig({}).tokenSecret, generated.tokenSecret);
  const given = loadConfig({ TOKEN_SECRET: 'x'.repeat(40), TICKET_SECRET: 'y'.repeat(40) });
  assert.equal(given.secretWasGenerated, false);
  assert.equal(given.tokenSecret, 'x'.repeat(40));
  assert.equal(given.ticketSecret, 'y'.repeat(40));
});

// ---------- the API: signup, login, roles, privacy (both repositories) ----------
const repositories = {
  memory: () => createMemoryRepository(),
  sqlite: () => createSqliteRepository(openDatabase(':memory:')),
};

for (const [name, makeRepo] of Object.entries(repositories)) {
  describe(`auth API (${name} repository)`, () => {
    let server; let base; let repo; let clock = Date.now();
    before(async () => {
      repo = makeRepo();
      server = createApp({ publicDir, repo, tokenSecret: TEST_SECRET, clock: { now: () => clock }, logger: { error() {} } });
      await new Promise((resolve) => server.listen(0, resolve));
      base = `http://127.0.0.1:${server.address().port}`;
    });
    after(() => new Promise((resolve) => server.close(resolve)));

    // A real HTTP call. Every error must have the standard shape.
    async function call(method, p, { token, body, headers = {} } = {}) {
      const res = await fetch(base + p, {
        method,
        headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined,
      });
      const json = await res.json();
      if (res.status >= 400) assert.deepEqual(Object.keys(json), ['error']);
      return { status: res.status, json, headers: res.headers };
    }
    const signup = (over = {}) => call('POST', '/api/auth/signup', { body: { name: 'Ada', email: `ada${Math.random()}@example.com`, password: 'password123', ...over } });
    const eventBody = { title: 'Lagos Tech Meetup', city: 'Lagos', venue: 'Landmark', startsAt: '2027-03-20T17:00:00Z' };

    // ----- S01 -----
    test('S01: signup creates an ATTENDEE, returns a token, and never returns the password or hash', async () => {
      const r = await signup({ email: 'New.Person@Example.com', password: 'longenough1' });
      assert.equal(r.status, 201);
      assert.equal(r.json.user.role, 'attendee');
      assert.equal(r.json.user.email, 'new.person@example.com'); // stored lower-case
      assert.ok(r.json.token);
      const text = JSON.stringify(r.json);
      assert.ok(!text.includes('longenough1'));
      assert.ok(!/hash|password/i.test(text));
    });

    test('S01: the password is stored only as a hash', async () => {
      await signup({ email: 'hashcheck@example.com', password: 'my-very-secret-pw' });
      const stored = await repo.getUserByEmail('hashcheck@example.com');
      assert.ok(stored.passwordHash.startsWith('scrypt$'));
      assert.ok(!JSON.stringify(stored).includes('my-very-secret-pw'));
    });

    test('S01: a repeated email (any capitals) is 409 EMAIL_TAKEN', async () => {
      await signup({ email: 'dup@example.com' });
      const again = await signup({ email: 'DUP@Example.com' });
      assert.equal(again.status, 409);
      assert.equal(again.json.error.code, 'EMAIL_TAKEN');
    });

    test('S01: two signups with the same email at the same moment give exactly one account', async () => {
      const results = await Promise.all([signup({ email: 'race@example.com' }), signup({ email: 'race@example.com' })]);
      assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
    });

    test('S01: bad signup input is 400 VALIDATION', async () => {
      for (const over of [{ password: '1234567' }, { password: 'x'.repeat(129) }, { password: 12345678 }, { email: 'not-an-email' }, { email: '' }, { name: '' }, { role: 'admin' }, { role: 'ORGANIZER' }]) {
        const r = await signup(over);
        assert.equal(r.status, 400, JSON.stringify(over));
        assert.equal(r.json.error.code, 'VALIDATION', JSON.stringify(over));
      }
      assert.equal((await call('POST', '/api/auth/signup', { body: ['x'] })).status, 400);
    });

    test('S01: a person can choose to sign up as an organizer', async () => {
      assert.equal((await signup({ role: 'organizer' })).json.user.role, 'organizer');
    });

    test('S01: login with the right password returns a token that works', async () => {
      await signup({ email: 'login@example.com', password: 'password123' });
      const r = await call('POST', '/api/auth/login', { body: { email: 'LOGIN@example.com', password: 'password123' } });
      assert.equal(r.status, 200);
      const me = await call('GET', '/api/auth/me', { token: r.json.token });
      assert.equal(me.json.user.email, 'login@example.com');
      assert.ok(!JSON.stringify(me.json).includes('password'));
    });

    test('S01: wrong password and unknown email give the SAME response', async () => {
      await signup({ email: 'real@example.com', password: 'password123' });
      const wrongPassword = await call('POST', '/api/auth/login', { body: { email: 'real@example.com', password: 'wrong-password' } });
      const unknownEmail = await call('POST', '/api/auth/login', { body: { email: 'nobody@example.com', password: 'password123' } });
      assert.equal(wrongPassword.status, 401);
      assert.equal(wrongPassword.json.error.code, 'INVALID_CREDENTIALS');
      assert.deepEqual(wrongPassword.json, unknownEmail.json);
      assert.equal(wrongPassword.status, unknownEmail.status);
    });

    test('S01: login without an email/password is 400, not a crash', async () => {
      assert.equal((await call('POST', '/api/auth/login', { body: {} })).status, 400);
      assert.equal((await call('POST', '/api/auth/login', { body: { email: 1, password: 2 } })).status, 400);
    });

    test('S01: missing, edited, wrong-type and expired tokens are all 401 UNAUTHENTICATED', async () => {
      const { token } = (await signup()).json;
      const [h, p, s] = token.split('.');
      const forged = `${h}.${b64({ sub: 'x', role: 'organizer', iat: 1, exp: 9_999_999_999 })}.${s}`;
      for (const headers of [
        {}, { authorization: 'Bearer ' }, { authorization: 'Bearer garbage' }, { authorization: `Bearer ${forged}` },
        { authorization: `Basic ${token}` }, { authorization: token }, { 'x-user-id': 'someone' },
      ]) {
        const r = await call('POST', '/api/events', { body: eventBody, headers });
        assert.equal(r.status, 401, JSON.stringify(headers));
        assert.equal(r.json.error.code, 'UNAUTHENTICATED');
        assert.equal(r.headers.get('www-authenticate'), 'Bearer');
      }
      clock += 3 * 60 * 60 * 1000; // 3 hours later: the 2-hour token has expired
      try {
        assert.equal((await call('GET', '/api/auth/me', { token })).json.error.code, 'UNAUTHENTICATED');
      } finally {
        clock -= 3 * 60 * 60 * 1000;
      }
    });

    test('a validly signed token for a user that does not exist is refused', async () => {
      const ghost = signToken({ sub: 'no-such-user', role: 'organizer' }, { secret: TEST_SECRET, ttlSeconds: 60 });
      assert.equal((await call('POST', '/api/events', { token: ghost, body: eventBody })).status, 401);
    });

    // ----- S13: roles and privacy -----
    test('S13: an attendee cannot create an event (403 FORBIDDEN)', async () => {
      const { token } = await makeUser(repo, { role: 'attendee' });
      const r = await call('POST', '/api/events', { token, body: eventBody });
      assert.equal(r.status, 403);
      assert.equal(r.json.error.code, 'FORBIDDEN');
    });

    test('S13: the role is read from the DATABASE, so a token that claims "organizer" is not enough', async () => {
      const { user } = await makeUser(repo, { role: 'attendee' });
      const lying = signToken({ sub: user.id, role: 'organizer' }, { secret: TEST_SECRET, ttlSeconds: 60 }); // validly signed, but wrong
      assert.equal((await call('POST', '/api/events', { token: lying, body: eventBody })).status, 403);
    });

    test('S13: an organizer cannot book, and an attendee cannot manage events', async () => {
      const org = await makeUser(repo, { role: 'organizer' });
      assert.equal((await call('POST', '/api/bookings', { token: org.token, body: { eventId: 'e', tierId: 't', quantity: 1 } })).status, 403);
      assert.equal((await call('GET', '/api/my/events', { token: (await makeUser(repo)).token })).status, 403);
      assert.equal((await call('GET', '/api/bookings', { token: org.token })).status, 403);
    });

    test('S13: organizer B cannot edit organizer A\'s event, but A can', async () => {
      const a = await makeUser(repo, { role: 'organizer' });
      const b = await makeUser(repo, { role: 'organizer' });
      const ev = (await call('POST', '/api/events', { token: a.token, body: eventBody })).json;
      const tierUrl = `/api/events/${ev.id}/tiers`;
      const tier = { name: 'G', priceCents: 100, capacity: 5 };
      assert.equal((await call('POST', tierUrl, { token: b.token, body: tier })).json.error.code, 'FORBIDDEN');
      assert.equal((await call('POST', `/api/events/${ev.id}/publish`, { token: b.token })).status, 403);
      assert.equal((await call('POST', `/api/events/${ev.id}/unpublish`, { token: b.token })).status, 403);
      assert.equal((await call('POST', tierUrl, { token: a.token, body: tier })).status, 201);
      assert.equal((await call('POST', `/api/events/${ev.id}/publish`, { token: a.token })).status, 200);
    });

    test('S13: attendee B cannot read, pay or cancel attendee A\'s booking (403 FORBIDDEN)', async () => {
      const org = await makeUser(repo, { role: 'organizer' });
      const a = await makeUser(repo);
      const b = await makeUser(repo);
      const ev = (await call('POST', '/api/events', { token: org.token, body: eventBody })).json;
      const tier = (await call('POST', `/api/events/${ev.id}/tiers`, { token: org.token, body: { name: 'G', priceCents: 100, capacity: 5 } })).json;
      await call('POST', `/api/events/${ev.id}/publish`, { token: org.token });
      const booking = (await call('POST', '/api/bookings', { token: a.token, body: { eventId: ev.id, tierId: tier.id, quantity: 1 } })).json;

      for (const [method, suffix] of [['GET', ''], ['POST', '/pay'], ['POST', '/cancel']]) {
        const r = await call(method, `/api/bookings/${booking.reference}${suffix}`, { token: b.token });
        assert.equal(r.status, 403, suffix);
        assert.equal(r.json.error.code, 'FORBIDDEN');
      }
      assert.equal((await call('GET', `/api/bookings/${booking.reference}`, { token: a.token })).status, 200);
    });

    test('S13: the list of bookings contains only the caller\'s own, newest first', async () => {
      const org = await makeUser(repo, { role: 'organizer' });
      const a = await makeUser(repo);
      const b = await makeUser(repo);
      const ev = (await call('POST', '/api/events', { token: org.token, body: { ...eventBody, title: 'List Test Gala' } })).json;
      const tier = (await call('POST', `/api/events/${ev.id}/tiers`, { token: org.token, body: { name: 'VIP', priceCents: 700, capacity: 20 } })).json;
      await call('POST', `/api/events/${ev.id}/publish`, { token: org.token });
      const book = (token, quantity) => call('POST', '/api/bookings', { token, body: { eventId: ev.id, tierId: tier.id, quantity } });
      const first = (await book(a.token, 1)).json;
      await book(b.token, 2);
      const second = (await book(a.token, 3)).json;

      const mine = (await call('GET', '/api/bookings', { token: a.token })).json.bookings;
      assert.deepEqual(mine.map((x) => x.reference), [second.reference, first.reference]);
      assert.ok(mine.every((x) => x.userId === a.user.id));
      assert.equal(mine[0].eventTitle, 'List Test Gala');
      assert.equal(mine[0].tierName, 'VIP');
      assert.equal((await call('GET', '/api/bookings', { token: (await makeUser(repo)).token })).json.bookings.length, 0);
    });

    test('an organizer sees their own events (drafts too) and nobody else\'s', async () => {
      const a = await makeUser(repo, { role: 'organizer' });
      const b = await makeUser(repo, { role: 'organizer' });
      const draft = (await call('POST', '/api/events', { token: a.token, body: { ...eventBody, title: 'My Draft' } })).json;
      await call('POST', '/api/events', { token: b.token, body: { ...eventBody, title: 'Their Event' } });
      const mine = (await call('GET', '/api/my/events', { token: a.token })).json.events;
      assert.deepEqual(mine.map((e) => e.event.title), ['My Draft']);
      assert.equal(mine[0].event.status, 'DRAFT');
      // a draft is hidden from the public but visible to its owner
      assert.equal((await call('GET', `/api/events/${draft.id}`)).status, 404);
      assert.equal((await call('GET', `/api/events/${draft.id}`, { token: a.token })).status, 200);
      assert.equal((await call('GET', `/api/events/${draft.id}`, { token: b.token })).status, 404);
      // an old or bad token on a PUBLIC page just means "anonymous", not an error
      assert.equal((await call('GET', '/api/events', { token: 'garbage' })).status, 200);
    });
  });
}

// ---------- a database file made BEFORE Build 7 still works ----------
test('migration: an old database without password_hash is upgraded in place', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ticketing-'));
  const file = path.join(dir, 'old.db');
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const old = new DatabaseSync(file);
    old.exec("CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, role TEXT NOT NULL CHECK (role IN ('organizer','attendee','staff')), created_at TEXT NOT NULL)");
    old.close();

    const repo = createSqliteRepository(openDatabase(file));
    const user = await repo.insertUser({ id: 'u1', name: 'Ada', email: 'ada@example.com', role: 'attendee', passwordHash: 'scrypt$x', createdAt: 'now' });
    assert.equal(user.passwordHash, 'scrypt$x');
    repo.close();
    openDatabase(file).close(); // opening it again must not fail (the column already exists)
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
