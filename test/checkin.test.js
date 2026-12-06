import { test, describe, beforeEach, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../src/db/connection.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createServices } from '../src/services/index.js';
import { createApp } from '../src/http/app.js';
import { createFakeClock } from '../src/lib/clock.js';
import { signTicket } from '../src/lib/ticketToken.js';
import { signToken } from '../src/lib/token.js';
import { TEST_SECRET, makeUser } from './helpers.js';

const publicDir = fileURLToPath(new URL('../public', import.meta.url));
const TICKET_SECRET = 'checkin-ticket-secret-checkin-0000001';
const DAY = 86_400_000;
const START = Date.parse('2027-03-20T17:00:00Z');
const errorCode = async (promise) => { try { await promise; } catch (e) { return e.code ?? `NOT_A_DOMAIN_ERROR: ${e.message}`; } return null; };

const repositories = {
  memory: () => createMemoryRepository(),
  sqlite: () => createSqliteRepository(openDatabase(':memory:')),
};

for (const [name, makeRepo] of Object.entries(repositories)) {
  describe(`check-in rules (${name} repository)`, () => {
    let repo; let clock; let s;

    beforeEach(() => {
      repo = makeRepo();
      clock = createFakeClock(START - 10 * DAY);
      s = createServices({ repo, tokenSecret: TEST_SECRET, ticketSecret: TICKET_SECRET, clock, logger: { error() {} } });
    });

    // An event with one tier, plus a staff member assigned to it.
    async function makeEvent(title = 'Door Gala') {
      const event = await s.eventService.createEvent('org', { title, city: 'Lagos', venue: 'Hall', startsAt: new Date(START).toISOString() });
      const tier = await s.eventService.addTier('org', event.id, { name: 'General', priceCents: 10_000, capacity: 200 });
      await s.eventService.publish('org', event.id);
      return { event, tier };
    }
    async function makeStaff(event, label = 'door') {
      const staff = await makeUser(repo, { name: `Staff ${label}`, role: 'staff', email: `${label}@example.com`, now: clock.now });
      await s.staffService.assign('org', event.id, { email: staff.user.email });
      return staff.user;
    }
    async function paidTicket(event, tier, { name = 'Ada Attendee', quantity = 2 } = {}) {
      const { user } = await makeUser(repo, { name, role: 'attendee' });
      const booking = await s.bookingService.book(user.id, { eventId: event.id, tierId: tier.id, quantity });
      const paid = await s.bookingService.pay(user.id, booking.reference);
      return { user, booking: paid, code: paid.ticketCode };
    }
    const scan = (staff, event, code) => s.checkinService.admit(staff, { eventId: event.id, code });

    test('a paid ticket is admitted, with the attendee\'s details and the time', async () => {
      const { event, tier } = await makeEvent();
      const staff = await makeStaff(event);
      const { booking, code } = await paidTicket(event, tier);
      clock.advance(10 * DAY + 3_600_000);
      const result = await scan(staff, event, code);
      assert.deepEqual([result.admitted, result.reference, result.quantity, result.tierName, result.attendeeName], [true, booking.reference, 2, 'General', 'Ada Attendee']);
      assert.equal(result.checkedInAt, new Date(clock.now()).toISOString());
      const saved = await repo.getBookingByReference(booking.reference);
      assert.deepEqual([saved.status, saved.checkedInAt, saved.checkedInBy], ['checked_in', result.checkedInAt, staff.id]);
    });

    test('scanning the same ticket again is ALREADY_CHECKED_IN and tells WHEN it was first used', async () => {
      const { event, tier } = await makeEvent();
      const staff = await makeStaff(event);
      const { booking, code } = await paidTicket(event, tier);
      const first = await scan(staff, event, code);
      clock.advance(5 * 60_000);
      const again = await scan(staff, event, code).catch((e) => e);
      assert.equal(again.code, 'ALREADY_CHECKED_IN');
      assert.equal(again.details.checkedInAt, first.checkedInAt, 'it reports the FIRST time, not now');
      assert.ok(again.message.includes(first.checkedInAt));
      assert.equal((await repo.getBookingByReference(booking.reference)).checkedInAt, first.checkedInAt, 'and the record is unchanged');
    });

    test('another staff member scanning the same ticket is refused too', async () => {
      const { event, tier } = await makeEvent();
      const a = await makeStaff(event, 'a'); const b = await makeStaff(event, 'b');
      const { code } = await paidTicket(event, tier);
      await scan(a, event, code);
      assert.equal(await errorCode(scan(b, event, code)), 'ALREADY_CHECKED_IN');
    });

    test('a pasted code with spaces and a new line still works', async () => {
      const { event, tier } = await makeEvent();
      const staff = await makeStaff(event);
      const { code } = await paidTicket(event, tier);
      assert.equal((await scan(staff, event, `  ${code}\r\n`)).admitted, true);
    });

    describe('forged, made-up and edited codes are INVALID_TICKET', () => {
      test('an EDITED reference: a code for another booking cannot be forged from a real one', async () => {
        const { event, tier } = await makeEvent();
        const staff = await makeStaff(event);
        const real = await paidTicket(event, tier);
        const victim = await paidTicket(event, tier, { name: 'Victim' });
        const [prefix, , signature] = real.code.split('.');
        const forgedPayload = Buffer.from(JSON.stringify({ r: victim.booking.reference, t: 1 })).toString('base64url');
        assert.equal(await errorCode(scan(staff, event, `${prefix}.${forgedPayload}.${signature}`)), 'INVALID_TICKET');
        assert.equal((await repo.getBookingByReference(victim.booking.reference)).status, 'paid', 'the victim\'s ticket is untouched');
      });
      test('a code signed with the wrong secret', async () => {
        const { event, tier } = await makeEvent();
        const staff = await makeStaff(event);
        const { booking } = await paidTicket(event, tier);
        const forged = signTicket({ reference: booking.reference, issuedAt: 1 }, { secret: 'attacker-chosen-secret-attacker-chosen-1' });
        assert.equal(await errorCode(scan(staff, event, forged)), 'INVALID_TICKET');
      });
      test('a LOGIN token is not a ticket', async () => {
        const { event } = await makeEvent();
        const staff = await makeStaff(event);
        const login = signToken({ sub: staff.id, role: 'staff' }, { secret: TEST_SECRET, ttlSeconds: 60 });
        assert.equal(await errorCode(scan(staff, event, login)), 'INVALID_TICKET');
      });
      test('a perfectly signed code for a booking that does not exist', async () => {
        const { event } = await makeEvent();
        const staff = await makeStaff(event);
        const code = signTicket({ reference: 'ZZZZZZ', issuedAt: 1 }, { secret: TICKET_SECRET });
        assert.equal(await errorCode(scan(staff, event, code)), 'INVALID_TICKET', 'same answer as a forged code: it reveals nothing about which references exist');
      });
      test('empty, random and oversized codes', async () => {
        const { event } = await makeEvent();
        const staff = await makeStaff(event);
        for (const junk of ['', 'hello', 'TK1.a.b', 'x'.repeat(10_000), '<script>alert(1)</script>', "' OR 1=1 --"]) {
          assert.equal(await errorCode(scan(staff, event, junk)), 'INVALID_TICKET', junk.slice(0, 20));
        }
        assert.equal(await errorCode(s.checkinService.admit(staff, { eventId: event.id, code: 12345 })), 'VALIDATION');
        assert.equal(await errorCode(s.checkinService.admit(staff, { eventId: event.id })), 'VALIDATION');
        assert.equal(await errorCode(s.checkinService.admit(staff, { code: 'x' })), 'VALIDATION');
      });
    });

    describe('real tickets that must not get in', () => {
      test('a ticket for a DIFFERENT event is WRONG_EVENT (and stays unused)', async () => {
        const gala = await makeEvent('Gala'); const expo = await makeEvent('Expo');
        const staff = await makeStaff(gala.event);
        await s.staffService.assign('org', expo.event.id, { email: staff.email }); // allowed at both
        const { booking, code } = await paidTicket(expo.event, expo.tier);
        assert.equal(await errorCode(scan(staff, gala.event, code)), 'WRONG_EVENT');
        assert.equal((await repo.getBookingByReference(booking.reference)).status, 'paid');
        assert.equal((await scan(staff, expo.event, code)).admitted, true, 'it works at its own event');
      });
      test('a CANCELLED and a REFUNDED booking are TICKET_CANCELLED (the code was valid when it was issued)', async () => {
        const { event, tier } = await makeEvent();
        const staff = await makeStaff(event);
        const a = await paidTicket(event, tier); const b = await paidTicket(event, tier);
        clock.set(START - DAY); // 0% refund: "cancelled"
        await s.bookingService.cancel(a.user.id, a.booking.reference);
        clock.set(START - 10 * DAY); // 100% refund: "refunded"
        await s.bookingService.cancel(b.user.id, b.booking.reference);
        assert.equal((await repo.getBookingByReference(a.booking.reference)).status, 'cancelled');
        assert.equal((await repo.getBookingByReference(b.booking.reference)).status, 'refunded');
        assert.equal(await errorCode(scan(staff, event, a.code)), 'TICKET_CANCELLED');
        assert.equal(await errorCode(scan(staff, event, b.code)), 'TICKET_CANCELLED');
      });
      test('an UNPAID booking is TICKET_NOT_PAID', async () => {
        const { event, tier } = await makeEvent();
        const staff = await makeStaff(event);
        const { user } = await makeUser(repo);
        const pending = await s.bookingService.book(user.id, { eventId: event.id, tierId: tier.id, quantity: 1 });
        const code = signTicket({ reference: pending.reference, issuedAt: 1 }, { secret: TICKET_SECRET }); // an attacker cannot make this, but the rule must hold anyway
        assert.equal(await errorCode(scan(staff, event, code)), 'TICKET_NOT_PAID');
      });
    });

    describe('who may check in', () => {
      test('staff NOT assigned to the event are FORBIDDEN, even with a perfect ticket', async () => {
        const { event, tier } = await makeEvent();
        await makeStaff(event, 'assigned');
        const outsider = (await makeUser(repo, { role: 'staff' })).user;
        const { booking, code } = await paidTicket(event, tier);
        assert.equal(await errorCode(scan(outsider, event, code)), 'FORBIDDEN');
        assert.equal((await repo.getBookingByReference(booking.reference)).status, 'paid');
      });
      test('assigned to ONE event does not allow another', async () => {
        const gala = await makeEvent('Gala'); const expo = await makeEvent('Expo');
        const staff = await makeStaff(gala.event);
        const { code } = await paidTicket(expo.event, expo.tier);
        assert.equal(await errorCode(scan(staff, expo.event, code)), 'FORBIDDEN');
      });
      test('only the event\'s organizer can assign staff, and only real staff accounts', async () => {
        const { event } = await makeEvent();
        const staff = (await makeUser(repo, { role: 'staff', email: 'real@example.com' })).user;
        const attendee = (await makeUser(repo, { role: 'attendee', email: 'att@example.com' })).user;
        assert.equal(await errorCode(s.staffService.assign('someone-else', event.id, { email: staff.email })), 'FORBIDDEN');
        assert.equal(await errorCode(s.staffService.assign('org', event.id, { email: attendee.email })), 'NOT_FOUND');
        assert.equal(await errorCode(s.staffService.assign('org', event.id, { email: 'nobody@example.com' })), 'NOT_FOUND');
        assert.equal(await errorCode(s.staffService.assign('org', event.id, {})), 'VALIDATION');
        assert.equal(await errorCode(s.staffService.assign('org', 'nope', { email: staff.email })), 'NOT_FOUND');
        const ok = await s.staffService.assign('org', event.id, { email: ' REAL@example.com ' });
        assert.deepEqual(ok.staff.map((p) => p.email), ['real@example.com']);
        await s.staffService.assign('org', event.id, { email: staff.email }); // assigning twice is harmless
        assert.equal((await s.staffService.list('org', event.id)).staff.length, 1);
        assert.deepEqual((await s.staffService.eventsFor(staff.id)).map((e) => e.id), [event.id]);
      });
    });

    describe('simultaneous scans', () => {
      test('50 scans of the SAME ticket at once: exactly one is admitted', async () => {
        const { event, tier } = await makeEvent();
        const staffMembers = await Promise.all(Array.from({ length: 5 }, (_, i) => makeStaff(event, `s${i}`)));
        const { booking, code } = await paidTicket(event, tier);
        const results = await Promise.allSettled(Array.from({ length: 50 }, (_, i) => scan(staffMembers[i % 5], event, code)));
        const admitted = results.filter((r) => r.status === 'fulfilled');
        assert.equal(admitted.length, 1);
        assert.ok(results.filter((r) => r.status === 'rejected').every((r) => r.reason.code === 'ALREADY_CHECKED_IN'));
        assert.ok(results.filter((r) => r.status === 'rejected').every((r) => r.reason.details.checkedInAt === admitted[0].value.checkedInAt), 'everyone is told the same first time');
        const saved = await repo.getBookingByReference(booking.reference);
        assert.equal(saved.status, 'checked_in');
        assert.ok(staffMembers.some((p) => p.id === saved.checkedInBy));
      });
      test('scanning at the same time as a cancel: exactly one of them wins, never both', async () => {
        const { event, tier } = await makeEvent();
        const staff = await makeStaff(event);
        const { user, booking, code } = await paidTicket(event, tier);
        const [scanned, cancelled] = await Promise.allSettled([scan(staff, event, code), s.bookingService.cancel(user.id, booking.reference)]);
        assert.notEqual(scanned.status === 'fulfilled', cancelled.status === 'fulfilled', 'one wins, the other is refused');
        const saved = await repo.getBookingByReference(booking.reference);
        assert.ok(['checked_in', 'refunded'].includes(saved.status));
      });
      test('20 DIFFERENT tickets scanned at once are all admitted', async () => {
        const { event, tier } = await makeEvent();
        const staff = await makeStaff(event);
        const tickets = await Promise.all(Array.from({ length: 20 }, (_, i) => paidTicket(event, tier, { name: `Guest ${i}`, quantity: 1 })));
        const results = await Promise.allSettled(tickets.map((t) => scan(staff, event, t.code)));
        assert.equal(results.filter((r) => r.status === 'fulfilled').length, 20);
      });
    });

    describe('the ticket code on a booking', () => {
      test('only PAID bookings have one; it is stable and carries no personal data', async () => {
        const { event, tier } = await makeEvent();
        const { user } = await makeUser(repo, { name: 'Private Person', email: 'private.person@example.com' });
        const pending = await s.bookingService.book(user.id, { eventId: event.id, tierId: tier.id, quantity: 1 });
        assert.equal(pending.ticketCode, undefined);
        assert.equal((await s.bookingService.getBooking(user.id, pending.reference)).ticketCode, undefined);
        const paid = await s.bookingService.pay(user.id, pending.reference);
        assert.ok(paid.ticketCode);
        assert.equal((await s.bookingService.getBooking(user.id, pending.reference)).ticketCode, paid.ticketCode, 'the same code every time');
        assert.equal((await s.bookingService.listForUser(user.id))[0].ticketCode, paid.ticketCode);
        const decoded = Buffer.from(paid.ticketCode.split('.')[1], 'base64url').toString();
        for (const secret of ['Private', 'private.person', user.id, 'example.com']) assert.ok(!paid.ticketCode.includes(secret) && !decoded.includes(secret), `the QR must not contain "${secret}"`);
      });
      test('nobody else can get someone\'s code, and a cancelled booking loses it', async () => {
        const { event, tier } = await makeEvent();
        const { user, booking } = await paidTicket(event, tier);
        const stranger = (await makeUser(repo)).user;
        assert.equal(await errorCode(s.bookingService.getBooking(stranger.id, booking.reference)), 'FORBIDDEN');
        await s.bookingService.cancel(user.id, booking.reference);
        assert.equal((await s.bookingService.getBooking(user.id, booking.reference)).ticketCode, undefined);
      });
    });
  });
}

// ---------- over HTTP ----------
describe('check-in over HTTP', () => {
  let server; let base; let repo; let clock; let org; let staff; let attendee; let event; let tier;
  before(async () => {
    repo = createSqliteRepository(openDatabase(':memory:'));
    clock = createFakeClock(START - 10 * DAY);
    server = createApp({ publicDir, repo, tokenSecret: TEST_SECRET, ticketSecret: TICKET_SECRET, clock, logger: { error() {} } });
    await new Promise((resolve) => server.listen(0, resolve));
    base = `http://127.0.0.1:${server.address().port}`;
    const as = (role, email) => makeUser(repo, { role, email, now: () => clock.now(), ttlSeconds: 365 * 86_400 });
    [org, staff, attendee] = await Promise.all([as('organizer'), as('staff', 'door@example.com'), as('attendee')]);
    event = await call('POST', '/api/events', org, { title: 'HTTP Door', city: 'Lagos', venue: 'Hall', startsAt: new Date(START).toISOString() });
    tier = await call('POST', `/api/events/${event.json.id}/tiers`, org, { name: 'General', priceCents: 5000, capacity: 10 });
    await call('POST', `/api/events/${event.json.id}/publish`, org);
  });
  after(() => new Promise((resolve) => server.close(resolve)));

  async function call(method, p, who, body) {
    const res = await fetch(base + p, { method, headers: { ...(who ? { authorization: `Bearer ${who.token}` } : {}), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const json = await res.json();
    if (res.status >= 400) assert.deepEqual(Object.keys(json), ['error']);
    return { status: res.status, json };
  }

  test('organizer assigns staff; staff sees only their events; strangers cannot assign', async () => {
    assert.equal((await call('POST', `/api/events/${event.json.id}/staff`, attendee, { email: 'door@example.com' })).status, 403);
    assert.equal((await call('POST', `/api/events/${event.json.id}/staff`, null, { email: 'door@example.com' })).status, 401);
    assert.equal((await call('POST', `/api/events/${event.json.id}/staff`, org, { email: 'nobody@example.com' })).status, 404);
    const assigned = await call('POST', `/api/events/${event.json.id}/staff`, org, { email: 'door@example.com' });
    assert.equal(assigned.status, 201);
    assert.equal(assigned.json.staff[0].email, 'door@example.com');
    assert.ok(!JSON.stringify(assigned.json).includes('passwordHash'));
    assert.equal((await call('GET', `/api/events/${event.json.id}/staff`, org)).json.staff.length, 1);
    assert.equal((await call('GET', '/api/staff/events', staff)).json.events[0].title, 'HTTP Door');
    assert.equal((await call('GET', '/api/staff/events', attendee)).status, 403);
  });

  test('the whole door story: book, pay, get a code, scan (admitted), scan again (already used)', async () => {
    const booking = (await call('POST', '/api/bookings', attendee, { eventId: event.json.id, tierId: tier.json.id, quantity: 2 })).json;
    assert.equal(booking.ticketCode, undefined, 'no ticket until it is paid');
    const paid = (await call('POST', `/api/bookings/${booking.reference}/pay`, attendee)).json;
    assert.match(paid.ticketCode, /^TK1\./);
    assert.equal((await call('GET', '/api/bookings', attendee)).json.bookings[0].ticketCode, paid.ticketCode);

    const admitted = await call('POST', '/api/checkin', staff, { eventId: event.json.id, code: paid.ticketCode });
    assert.equal(admitted.status, 200);
    assert.deepEqual([admitted.json.admitted, admitted.json.quantity, admitted.json.reference], [true, 2, booking.reference]);

    clock.advance(60_000);
    const again = await call('POST', '/api/checkin', staff, { eventId: event.json.id, code: paid.ticketCode });
    assert.equal(again.status, 409);
    assert.equal(again.json.error.code, 'ALREADY_CHECKED_IN');
    assert.equal(again.json.error.details.checkedInAt, admitted.json.checkedInAt);
    assert.equal((await call('GET', `/api/bookings/${booking.reference}`, attendee)).json.status, 'checked_in');
  });

  test('roles: attendees and organizers cannot check in, logged-out callers get 401', async () => {
    const body = { eventId: event.json.id, code: 'TK1.a.b' };
    assert.equal((await call('POST', '/api/checkin', attendee, body)).status, 403);
    assert.equal((await call('POST', '/api/checkin', org, body)).status, 403);
    assert.equal((await call('POST', '/api/checkin', null, body)).status, 401);
  });

  test('bad codes are 400 INVALID_TICKET; staff for another event are 403', async () => {
    const bad = await call('POST', '/api/checkin', staff, { eventId: event.json.id, code: 'nonsense' });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error.code, 'INVALID_TICKET');
    const otherStaff = await makeUser(repo, { role: 'staff', now: () => clock.now(), ttlSeconds: 86_400 });
    assert.equal((await call('POST', '/api/checkin', otherStaff, { eventId: event.json.id, code: 'nonsense' })).status, 403);
  });

  test('the sold ticket codes work only against the secret that made them', async () => {
    const other = createApp({ publicDir, repo, tokenSecret: TEST_SECRET, ticketSecret: 'a-different-ticket-secret-for-this-server-01', clock, logger: { error() {} } });
    await new Promise((resolve) => other.listen(0, resolve));
    try {
      const booking = (await call('POST', '/api/bookings', attendee, { eventId: event.json.id, tierId: tier.json.id, quantity: 1 })).json;
      const paid = (await call('POST', `/api/bookings/${booking.reference}/pay`, attendee)).json;
      const res = await fetch(`http://127.0.0.1:${other.address().port}/api/checkin`, { method: 'POST', headers: { authorization: `Bearer ${staff.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ eventId: event.json.id, code: paid.ticketCode }) });
      assert.equal((await res.json()).error.code, 'INVALID_TICKET');
    } finally {
      await new Promise((resolve) => other.close(resolve));
    }
  });
});
