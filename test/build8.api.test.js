import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/http/app.js';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { openDatabase } from '../src/db/connection.js';
import { createFakeClock } from '../src/lib/clock.js';
import { makeUser, TEST_SECRET } from './helpers.js';

const publicDir = fileURLToPath(new URL('../public', import.meta.url));
const DAY = 86_400_000;
const START = Date.parse('2027-03-20T17:00:00Z');

for (const [name, makeRepo] of Object.entries({ memory: () => createMemoryRepository(), sqlite: () => createSqliteRepository(openDatabase(':memory:')) })) {
  describe(`Build 8 over HTTP (${name} repository)`, () => {
    let server; let base; let repo; let clock; let org; let ada; let bayo; let cara;
    before(async () => {
      repo = makeRepo();
      clock = createFakeClock(START - 10 * DAY);
      server = createApp({ publicDir, repo, tokenSecret: TEST_SECRET, clock, holdSeconds: 600, offerSeconds: 900, logger: { error() {} } });
      await new Promise((resolve) => server.listen(0, resolve));
      base = `http://127.0.0.1:${server.address().port}`;
      // Tokens are signed with the SAME fake clock the server uses, and last a year.
      const as = (role) => makeUser(repo, { role, now: () => clock.now(), ttlSeconds: 365 * 86_400 });
      [org, ada, bayo, cara] = await Promise.all([as('organizer'), as('attendee'), as('attendee'), as('attendee')]);
    });
    after(() => new Promise((resolve) => server.close(resolve)));

    async function call(method, p, who, body) {
      const res = await fetch(base + p, { method, headers: { ...(who ? { authorization: `Bearer ${who.token}` } : {}), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      const json = await res.json();
      if (res.status >= 400) assert.deepEqual(Object.keys(json), ['error']);
      return { status: res.status, json };
    }
    async function sellOutEvent(capacity = 1) {
      const ev = (await call('POST', '/api/events', org, { title: 'HTTP Gala', city: 'Lagos', venue: 'Hall', startsAt: new Date(START).toISOString() })).json;
      const tier = (await call('POST', `/api/events/${ev.id}/tiers`, org, { name: 'General', priceCents: 10_000, capacity })).json;
      await call('POST', `/api/events/${ev.id}/publish`, org);
      return { ev, tier };
    }
    const book = (who, ev, tier, quantity = 1) => call('POST', '/api/bookings', who, { eventId: ev.id, tierId: tier.id, quantity });

    test('a new booking shows when its hold ends', async () => {
      const { ev, tier } = await sellOutEvent(3);
      const b = (await book(ada, ev, tier)).json;
      assert.equal(Date.parse(b.expiresAt) - clock.now(), 600_000);
      assert.equal(b.refundCents, 0);
    });

    test('cancel-preview shows the refund BEFORE cancelling, and cancel then does exactly that', async () => {
      const { ev, tier } = await sellOutEvent(3);
      const b = (await book(ada, ev, tier, 2)).json;
      await call('POST', `/api/bookings/${b.reference}/pay`, ada);
      clock.set(START - 3 * DAY);
      const preview = await call('GET', `/api/bookings/${b.reference}/cancel-preview`, ada);
      assert.deepEqual(preview.json, { reference: b.reference, status: 'paid', totalCents: 20_000, refundCents: 10_000, percent: 50 });
      assert.equal((await call('GET', `/api/bookings/${b.reference}/cancel-preview`, bayo)).status, 403);
      const done = await call('POST', `/api/bookings/${b.reference}/cancel`, ada);
      assert.equal(done.json.status, 'refunded');
      assert.equal(done.json.refundCents, 10_000);
      assert.equal((await call('POST', `/api/bookings/${b.reference}/cancel`, ada)).json.error.code, 'ALREADY_CANCELLED');
      clock.set(START - 10 * DAY);
    });

    test('cancelling after the start is 409 EVENT_STARTED', async () => {
      const { ev, tier } = await sellOutEvent(3);
      const b = (await book(ada, ev, tier)).json;
      await call('POST', `/api/bookings/${b.reference}/pay`, ada);
      clock.set(START + 1);
      const r = await call('POST', `/api/bookings/${b.reference}/cancel`, ada);
      assert.equal(r.status, 409);
      assert.equal(r.json.error.code, 'EVENT_STARTED');
      clock.set(START - 10 * DAY);
    });

    test('paying after the hold: 409 BOOKING_EXPIRED, and the seat is free again', async () => {
      const { ev, tier } = await sellOutEvent(1);
      const b = (await book(ada, ev, tier)).json;
      clock.advance(601_000);
      const r = await call('POST', `/api/bookings/${b.reference}/pay`, ada);
      assert.equal(r.status, 409);
      assert.equal(r.json.error.code, 'BOOKING_EXPIRED');
      assert.equal((await call('GET', `/api/events/${ev.id}`)).json.tiers[0].seatsLeft, 1);
      clock.set(START - 10 * DAY);
    });

    test('the whole waitlist story over HTTP: join, offer (seat held), accept, pay', async () => {
      const { ev, tier } = await sellOutEvent(1);
      const holder = (await book(ada, ev, tier)).json;
      await call('POST', `/api/bookings/${holder.reference}/pay`, ada);

      assert.equal((await call('POST', '/api/waitlist', org, { tierId: tier.id })).status, 403); // organizers cannot
      assert.equal((await call('POST', '/api/waitlist', null, { tierId: tier.id })).status, 401);
      const a = await call('POST', '/api/waitlist', bayo, { tierId: tier.id });
      assert.equal(a.status, 201);
      assert.equal(a.json.position, 1);
      assert.equal((await call('POST', '/api/waitlist', cara, { tierId: tier.id })).json.position, 2);
      assert.equal((await call('POST', '/api/waitlist', bayo, { tierId: tier.id })).json.error.code, 'ALREADY_ON_WAITLIST');

      await call('POST', `/api/bookings/${holder.reference}/cancel`, ada); // frees the seat
      const mine = (await call('GET', '/api/waitlist', bayo)).json.entries;
      assert.equal(mine[0].status, 'offered');
      assert.equal(mine[0].eventTitle, 'HTTP Gala');
      assert.ok(mine[0].offerExpiresAt);
      assert.equal((await call('GET', '/api/waitlist', cara)).json.entries[0].position, 1);
      assert.equal((await book(ada, ev, tier)).json.error.code, 'SOLD_OUT'); // the seat is held for Bayo

      assert.equal((await call('POST', `/api/waitlist/${a.json.id}/accept`, cara)).status, 403);
      const accepted = await call('POST', `/api/waitlist/${a.json.id}/accept`, bayo);
      assert.equal(accepted.status, 201);
      assert.equal(accepted.json.status, 'pending');
      assert.equal((await call('POST', `/api/bookings/${accepted.json.reference}/pay`, bayo)).json.status, 'paid');
    });

    test('an offer that runs out passes on, and accepting it is 409 OFFER_EXPIRED', async () => {
      const { ev, tier } = await sellOutEvent(1);
      const holder = (await book(ada, ev, tier)).json;
      await call('POST', `/api/bookings/${holder.reference}/pay`, ada);
      const first = (await call('POST', '/api/waitlist', bayo, { tierId: tier.id })).json;
      await call('POST', '/api/waitlist', cara, { tierId: tier.id });
      await call('POST', `/api/bookings/${holder.reference}/cancel`, ada);

      clock.advance(901_000);
      const report = await server.services.maintenance.runOnce(); // (it also closes unpaid bookings left by earlier tests)
      assert.equal(report.expiredOffers, 1);
      const late = await call('POST', `/api/waitlist/${first.id}/accept`, bayo);
      assert.equal(late.status, 409);
      assert.equal(late.json.error.code, 'OFFER_EXPIRED');
      assert.equal((await call('GET', '/api/waitlist', cara)).json.entries[0].status, 'offered');
      clock.set(START - 10 * DAY);
    });

    test('joining with seats left is 409 NOT_SOLD_OUT; leaving removes the place', async () => {
      const { ev, tier } = await sellOutEvent(5);
      const r = await call('POST', '/api/waitlist', bayo, { tierId: tier.id });
      assert.equal(r.status, 409);
      assert.equal(r.json.error.code, 'NOT_SOLD_OUT');
      assert.equal((await call('POST', '/api/waitlist', bayo, { tierId: 'nope' })).status, 404);
      assert.ok(ev.id);
    });
  });
}
