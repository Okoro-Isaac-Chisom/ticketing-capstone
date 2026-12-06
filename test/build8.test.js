import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db/connection.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createServices } from '../src/services/index.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';
import { createFakeClock } from '../src/lib/clock.js';
import { TEST_SECRET, codeOf } from './helpers.js';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const START = Date.parse('2027-03-20T17:00:00Z'); // the test event starts here
const HOLD = 600;                                  // seconds an unpaid booking is held
const OFFER = 900;                                 // seconds a waitlist offer lasts

const repositories = {
  memory: () => createMemoryRepository(),
  sqlite: () => createSqliteRepository(openDatabase(':memory:')),
};

// Catch an async error and return its code (null if nothing was thrown).
const errorCode = async (promise) => { try { await promise; } catch (e) { return e.code ?? `NOT_A_DOMAIN_ERROR: ${e.message}`; } return null; };

for (const [name, makeRepo] of Object.entries(repositories)) {
  describe(`Build 8 rules (${name} repository)`, () => {
    let repo; let clock; let s; let refunds; let charges; let failRefund;

    // A fresh world for every test: repository, fake clock, services, and a gateway that records calls.
    beforeEach(() => {
      repo = makeRepo();
      clock = createFakeClock(START - 10 * DAY); // by default the event is 10 days away
      refunds = []; charges = 0; failRefund = false;
      const real = createMockPaymentGateway();
      const gateway = {
        charge: async (a) => { const r = await real.charge(a); if (r.ok) charges += 1; return r; },
        refund: async (a) => { if (failRefund) throw new Error('gateway down'); refunds.push(a); return real.refund(a); },
      };
      s = createServices({ repo, tokenSecret: TEST_SECRET, gateway, clock, holdSeconds: HOLD, offerSeconds: OFFER, logger: { error() {} } });
    });

    // A published event starting at START, with one tier.
    async function makeEvent({ capacity = 3, priceCents = 10_000 } = {}) {
      const event = await s.eventService.createEvent('org', { title: 'Test Gala', city: 'Lagos', venue: 'Hall', startsAt: new Date(START).toISOString() });
      const tier = await s.eventService.addTier('org', event.id, { name: 'General', priceCents, capacity });
      await s.eventService.publish('org', event.id);
      return { event, tier };
    }
    const tierNow = (tierId) => repo.getTier(tierId);
    const book = (user, tier, quantity = 1) => s.bookingService.book(user, { eventId: tier.eventId, tierId: tier.id, quantity });
    async function bookAndPay(user, tier, quantity = 1) {
      const b = await book(user, tier, quantity);
      return s.bookingService.pay(user, b.reference);
    }
    const invariant = async (tierId) => {
      const t = await tierNow(tierId);
      assert.ok(t.sold >= 0 && t.held >= 0 && t.sold + t.held <= t.capacity, `invariant broken: sold ${t.sold}, held ${t.held}, capacity ${t.capacity}`);
    };

    // ================= S09: cancel and refund =================
    describe('S09 cancel and refund', () => {
      for (const [label, daysBefore, percent, refundCents] of [
        ['10 days away: 100%', 10, 100, 20_000], ['exactly 7 days away: 100%', 7, 100, 20_000],
        ['3 days away: 50%', 3, 50, 10_000], ['exactly 2 days away: 50%', 2, 50, 10_000],
        ['1 day away: 0% (seats still released)', 1, 0, 0],
      ]) {
        test(label, async () => {
          const { tier } = await makeEvent();
          const paid = await bookAndPay('ada', tier, 2); // 2 x 10,000 = 20,000
          assert.equal((await tierNow(tier.id)).sold, 2);
          clock.set(START - daysBefore * DAY);

          const preview = await s.bookingService.previewCancel('ada', paid.reference);
          assert.deepEqual([preview.percent, preview.refundCents, preview.totalCents], [percent, refundCents, 20_000]);

          const cancelled = await s.bookingService.cancel('ada', paid.reference);
          assert.equal(cancelled.refundCents, refundCents);
          assert.equal(cancelled.status, refundCents > 0 ? 'refunded' : 'cancelled');
          assert.equal(refunds.length, refundCents > 0 ? 1 : 0, 'the gateway is only called when there is money to return');
          if (refundCents > 0) {
            assert.equal(refunds[0].amountCents, refundCents);
            assert.ok(refunds[0].chargeId);
          }
          assert.equal((await tierNow(tier.id)).sold, 0, 'seats are released');
          await invariant(tier.id);
        });
      }

      test('cancelling twice is refused and the seats are NOT released a second time', async () => {
        const { tier } = await makeEvent();
        const other = await book('bayo', tier, 1); // someone else keeps a seat
        const paid = await bookAndPay('ada', tier, 1);
        await s.bookingService.cancel('ada', paid.reference);
        assert.equal((await tierNow(tier.id)).sold, 1);
        assert.equal(await errorCode(s.bookingService.cancel('ada', paid.reference)), 'ALREADY_CANCELLED');
        assert.equal((await tierNow(tier.id)).sold, 1, 'still 1: the seat was not released again');
        assert.equal(refunds.length, 1, 'and the money was not refunded again');
        assert.ok(other.reference);
      });

      test('a 0%-refund (cancelled) booking cannot be cancelled again either', async () => {
        const { tier } = await makeEvent();
        const paid = await bookAndPay('ada', tier, 1);
        clock.set(START - DAY);
        await s.bookingService.cancel('ada', paid.reference);
        assert.equal(await errorCode(s.bookingService.cancel('ada', paid.reference)), 'ALREADY_CANCELLED');
        assert.equal((await tierNow(tier.id)).sold, 0);
      });

      test('20 cancels at the same moment: one refund, seats released once', async () => {
        const { tier } = await makeEvent({ capacity: 5 });
        await book('bayo', tier, 2);
        const paid = await bookAndPay('ada', tier, 2);
        assert.equal((await tierNow(tier.id)).sold, 4);
        const results = await Promise.allSettled(Array.from({ length: 20 }, () => s.bookingService.cancel('ada', paid.reference)));
        assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
        assert.ok(results.filter((r) => r.status === 'rejected').every((r) => r.reason.code === 'ALREADY_CANCELLED'));
        assert.equal(refunds.length, 1);
        assert.equal((await tierNow(tier.id)).sold, 2, 'only Ada\'s 2 seats came back');
        await invariant(tier.id);
      });

      test('after the event has started nothing can be cancelled (EVENT_STARTED) and nothing changes', async () => {
        const { tier } = await makeEvent();
        const paid = await bookAndPay('ada', tier, 1);
        clock.set(START);
        assert.equal(await errorCode(s.bookingService.cancel('ada', paid.reference)), 'EVENT_STARTED');
        assert.equal(await errorCode(s.bookingService.previewCancel('ada', paid.reference)), 'EVENT_STARTED');
        assert.equal((await repo.getBookingByReference(paid.reference)).status, 'paid');
        assert.equal((await tierNow(tier.id)).sold, 1);
      });

      test('if the gateway refund FAILS, the booking stays paid and the seats stay taken', async () => {
        const { tier } = await makeEvent();
        const paid = await bookAndPay('ada', tier, 1);
        failRefund = true;
        assert.equal(await errorCode(s.bookingService.cancel('ada', paid.reference)), 'NOT_A_DOMAIN_ERROR: gateway down');
        const after = await repo.getBookingByReference(paid.reference);
        assert.equal(after.status, 'paid');
        assert.equal(after.refundCents, 0);
        assert.equal((await tierNow(tier.id)).sold, 1);
        failRefund = false;
        assert.equal((await s.bookingService.cancel('ada', paid.reference)).status, 'refunded'); // and trying again works
      });

      test('cancelling an UNPAID booking releases its seats and calls no refund', async () => {
        const { tier } = await makeEvent();
        const pending = await book('ada', tier, 2);
        const quote = await s.bookingService.previewCancel('ada', pending.reference);
        assert.deepEqual([quote.refundCents, quote.percent], [0, 0]);
        assert.equal((await s.bookingService.cancel('ada', pending.reference)).status, 'cancelled');
        assert.equal(refunds.length, 0);
        assert.equal((await tierNow(tier.id)).sold, 0);
      });

      test('a checked-in ticket cannot be cancelled, and only the owner can cancel', async () => {
        const { tier } = await makeEvent();
        const paid = await bookAndPay('ada', tier, 1);
        assert.equal(await errorCode(s.bookingService.cancel('bayo', paid.reference)), 'FORBIDDEN');
        assert.equal(await errorCode(s.bookingService.previewCancel('bayo', paid.reference)), 'FORBIDDEN');
        await repo.transitionBooking(paid.reference, 'paid', 'checked_in');
        assert.equal(await errorCode(s.bookingService.cancel('ada', paid.reference)), 'INVALID_TRANSITION');
        assert.equal((await tierNow(tier.id)).sold, 1);
      });
    });

    // ================= S10: unpaid bookings expire =================
    describe('S10 unpaid bookings expire', () => {
      test('a new booking records when its hold ends', async () => {
        const { tier } = await makeEvent();
        const b = await book('ada', tier, 1);
        assert.equal(Date.parse(b.expiresAt) - Date.parse(b.createdAt), HOLD * 1000);
      });

      test('after the hold time the job cancels the booking and releases the seats ONCE', async () => {
        const { tier } = await makeEvent();
        const b = await book('ada', tier, 2);
        clock.advance(HOLD * 1000 - 1);
        assert.deepEqual(await s.maintenance.runOnce(), { expiredBookings: 0, expiredOffers: 0 }); // 1 ms early: nothing
        assert.equal((await tierNow(tier.id)).sold, 2);

        clock.advance(1); // exactly at expiresAt
        assert.equal((await s.maintenance.runOnce()).expiredBookings, 1);
        const after = await repo.getBookingByReference(b.reference);
        assert.equal(after.status, 'cancelled');
        assert.equal(after.cancelReason, 'expired');
        assert.equal((await tierNow(tier.id)).sold, 0);

        assert.equal((await s.maintenance.runOnce()).expiredBookings, 0); // running again changes nothing
        assert.equal((await tierNow(tier.id)).sold, 0);
      });

      test('a PAID booking is never touched by the job', async () => {
        const { tier } = await makeEvent();
        const paid = await bookAndPay('ada', tier, 1);
        clock.advance(5 * DAY);
        assert.equal((await s.maintenance.runOnce()).expiredBookings, 0);
        assert.equal((await repo.getBookingByReference(paid.reference)).status, 'paid');
        assert.equal((await tierNow(tier.id)).sold, 1);
      });

      test('paying an expired booking is BOOKING_EXPIRED, whether or not the job has run, and nobody is charged', async () => {
        const { tier } = await makeEvent();
        const a = await book('ada', tier, 1);
        const b = await book('bayo', tier, 1);
        clock.advance(HOLD * 1000 + 1);
        assert.equal(await errorCode(s.bookingService.pay('ada', a.reference)), 'BOOKING_EXPIRED'); // before the job ran
        assert.equal((await tierNow(tier.id)).sold, 1, 'the seat was released now, exactly once');
        await s.maintenance.runOnce();
        assert.equal(await errorCode(s.bookingService.pay('bayo', b.reference)), 'BOOKING_EXPIRED'); // after the job ran
        assert.equal(await errorCode(s.bookingService.pay('ada', a.reference)), 'BOOKING_EXPIRED'); // and again
        assert.equal((await tierNow(tier.id)).sold, 0);
        assert.equal(charges, 0);
      });

      test('paying at EXACTLY the expiry moment is too late (BOOKING_EXPIRED), 1 ms earlier is fine', async () => {
        const { tier } = await makeEvent();
        const late = await book('ada', tier, 1);
        const early = await book('bayo', tier, 1);
        clock.advance(HOLD * 1000 - 1);
        assert.equal((await s.bookingService.pay('bayo', early.reference)).status, 'paid');
        clock.advance(1);
        assert.equal(await errorCode(s.bookingService.pay('ada', late.reference)), 'BOOKING_EXPIRED');
      });

      test('one millisecond before the hold ends, paying still works', async () => {
        const { tier } = await makeEvent();
        const b = await book('ada', tier, 1);
        clock.advance(HOLD * 1000 - 1);
        assert.equal((await s.bookingService.pay('ada', b.reference)).status, 'paid');
      });

      test('the job and a simultaneous cancel release the seats only once', async () => {
        const { tier } = await makeEvent();
        const b = await book('ada', tier, 2);
        clock.advance(HOLD * 1000 + 1);
        await Promise.allSettled([s.maintenance.runOnce(), s.bookingService.cancel('ada', b.reference), s.maintenance.runOnce()]);
        assert.equal((await tierNow(tier.id)).sold, 0, 'not -2');
        await invariant(tier.id);
      });

      test('a customer who is charged just as the hold expires is refunded automatically', async () => {
        const { tier } = await makeEvent();
        const b = await book('ada', tier, 1);
        // The hold expires "during" the payment: the job wins the race between the charge and marking it paid.
        const slow = createMockPaymentGateway();
        s = createServices({ repo, tokenSecret: TEST_SECRET, clock, holdSeconds: HOLD, offerSeconds: OFFER, logger: { error() {} },
          gateway: { charge: async (a) => { await repo.transitionBooking(b.reference, 'pending', 'cancelled', { cancelReason: 'expired' }); return slow.charge(a); },
            refund: async (a) => { refunds.push(a); return slow.refund(a); } } });
        assert.equal(await errorCode(s.bookingService.pay('ada', b.reference)), 'BOOKING_EXPIRED');
        assert.equal(refunds.length, 1, 'the money was returned');
        assert.equal(refunds[0].amountCents, 10_000);
      });
    });

    // ================= S11 + S12: waitlist =================
    describe('S11 + S12 waitlist', () => {
      // A sold-out tier with `capacity` seats, all held by "holder-N" paid bookings; returns those bookings.
      async function soldOutTier(capacity = 1, quantity = 1) {
        const { tier } = await makeEvent({ capacity });
        const holders = [];
        for (let i = 0; i < capacity / quantity; i += 1) holders.push(await bookAndPay(`holder-${i}`, tier, quantity));
        return { tier, holders };
      }
      const join = (user, tier, quantity = 1) => s.waitlistService.join(user, { tierId: tier.id, quantity });

      test('S11: joining a sold-out tier puts you at the END of the line', async () => {
        const { tier } = await soldOutTier();
        assert.equal((await join('A', tier)).position, 1);
        assert.equal((await join('B', tier)).position, 2);
        assert.equal((await join('C', tier)).position, 3);
      });

      test('S11: a tier with seats left is NOT_SOLD_OUT', async () => {
        const { tier } = await makeEvent({ capacity: 3 });
        await book('x', tier, 2);
        assert.equal(await errorCode(join('A', tier)), 'NOT_SOLD_OUT');
        await book('y', tier, 1);
        assert.equal((await join('A', tier)).position, 1); // now it IS sold out
      });

      test('S11: joining twice is ALREADY_ON_WAITLIST (even two requests at the same moment)', async () => {
        const { tier } = await soldOutTier();
        await join('A', tier);
        assert.equal(await errorCode(join('A', tier)), 'ALREADY_ON_WAITLIST');
        const both = await Promise.allSettled([join('B', tier), join('B', tier)]);
        assert.equal(both.filter((r) => r.status === 'fulfilled').length, 1);
        assert.equal(both.find((r) => r.status === 'rejected').reason.code, 'ALREADY_ON_WAITLIST');
        assert.equal((await repo.listWaitingEntries(tier.id)).length, 2);
      });

      test('S11: bad input and unknown tiers', async () => {
        const { tier } = await soldOutTier();
        assert.equal(await errorCode(s.waitlistService.join('A', { tierId: 'nope' })), 'NOT_FOUND');
        assert.equal(await errorCode(s.waitlistService.join('A', {})), 'VALIDATION');
        for (const quantity of [0, 11, 1.5, '2']) assert.equal(await errorCode(join('A', tier, quantity)), 'VALIDATION', String(quantity));
      });

      test('S12: with A, B, C waiting and one seat freed, A (not B or C) is offered it, and it is HELD', async () => {
        const { tier, holders } = await soldOutTier(1);
        await join('A', tier); await join('B', tier); await join('C', tier);
        await s.bookingService.cancel('holder-0', holders[0].reference); // frees the seat
        const [a, b, c] = await Promise.all(['A', 'B', 'C'].map((u) => s.waitlistService.listMine(u)));
        assert.equal(a[0].status, 'offered');
        assert.ok(a[0].offerExpiresAt);
        assert.equal(b[0].status, 'waiting');
        assert.equal(b[0].position, 1, 'B moved up to first in line');
        assert.equal(c[0].position, 2);
        const t = await tierNow(tier.id);
        assert.deepEqual([t.sold, t.held], [0, 1]);
        // The hold is REAL: a stranger cannot book the seat.
        assert.equal(await errorCode(book('stranger', tier, 1)), 'SOLD_OUT');
        assert.equal(await errorCode(join('late', tier)), null, 'and a late person can only join the line');
        await invariant(tier.id);
      });

      test('S12: if A does not accept in time, the seat passes to B (and the hold moves, it does not double)', async () => {
        const { tier, holders } = await soldOutTier(1);
        await join('A', tier); await join('B', tier); await join('C', tier);
        await s.bookingService.cancel('holder-0', holders[0].reference);
        clock.advance(OFFER * 1000 - 1);
        assert.equal((await s.maintenance.runOnce()).expiredOffers, 0); // 1 ms early
        clock.advance(1);
        assert.equal((await s.maintenance.runOnce()).expiredOffers, 1);
        const [a, b, c] = await Promise.all(['A', 'B', 'C'].map((u) => s.waitlistService.listMine(u)));
        assert.equal(a[0].status, 'expired');
        assert.equal(b[0].status, 'offered');
        assert.equal(c[0].status, 'waiting');
        const t = await tierNow(tier.id);
        assert.deepEqual([t.sold, t.held], [0, 1]);
      });

      test('S12: an expired offer cannot be accepted (OFFER_EXPIRED) - before OR after the job runs', async () => {
        const { tier, holders } = await soldOutTier(1);
        const entryA = await join('A', tier); await join('B', tier);
        await s.bookingService.cancel('holder-0', holders[0].reference);
        clock.advance(OFFER * 1000 + 1);
        assert.equal(await errorCode(s.waitlistService.accept('A', entryA.id)), 'OFFER_EXPIRED'); // job has not run yet
        assert.equal((await s.waitlistService.listMine('B'))[0].status, 'offered', 'and it passed on to B right away');
        assert.equal(await errorCode(s.waitlistService.accept('A', entryA.id)), 'OFFER_EXPIRED'); // again, now closed
        assert.deepEqual([(await tierNow(tier.id)).sold, (await tierNow(tier.id)).held], [0, 1]);
      });

      test('S12: accepting makes a PENDING booking at the right price, with a payment deadline, and the hold becomes sold', async () => {
        const { tier, holders } = await soldOutTier(1);
        const entry = await join('A', tier);
        await s.bookingService.cancel('holder-0', holders[0].reference);
        const booking = await s.waitlistService.accept('A', entry.id);
        assert.deepEqual([booking.status, booking.quantity, booking.totalCents, booking.userId], ['pending', 1, 10_000, 'A']);
        assert.equal(Date.parse(booking.expiresAt) - clock.now(), HOLD * 1000);
        const t = await tierNow(tier.id);
        assert.deepEqual([t.sold, t.held], [1, 0]);
        assert.equal((await s.bookingService.pay('A', booking.reference)).status, 'paid'); // and A can pay
        assert.equal(await errorCode(s.waitlistService.accept('A', entry.id)), 'INVALID_STATE', 'accepting twice is refused');
        await invariant(tier.id);
      });

      test('S12: an accepted offer that is never paid expires too, and the seat goes to the next person', async () => {
        const { tier, holders } = await soldOutTier(1);
        const entryA = await join('A', tier); await join('B', tier);
        await s.bookingService.cancel('holder-0', holders[0].reference);
        await s.waitlistService.accept('A', entryA.id);
        clock.advance(HOLD * 1000 + 1);
        await s.maintenance.runOnce();
        assert.equal((await s.waitlistService.listMine('B'))[0].status, 'offered');
        assert.deepEqual([(await tierNow(tier.id)).sold, (await tierNow(tier.id)).held], [0, 1]);
      });

      test('only the owner can accept or leave; strangers get FORBIDDEN', async () => {
        const { tier, holders } = await soldOutTier(1);
        const entry = await join('A', tier);
        await s.bookingService.cancel('holder-0', holders[0].reference);
        assert.equal(await errorCode(s.waitlistService.accept('B', entry.id)), 'FORBIDDEN');
        assert.equal(await errorCode(s.waitlistService.leave('B', entry.id)), 'FORBIDDEN');
        assert.equal(await errorCode(s.waitlistService.accept('A', 'nope')), 'NOT_FOUND');
      });

      test('accepting when you have no offer yet is INVALID_STATE', async () => {
        const { tier } = await soldOutTier(1);
        const entry = await join('A', tier);
        assert.equal(await errorCode(s.waitlistService.accept('A', entry.id)), 'INVALID_STATE');
      });

      test('turning an offer down (leave) passes the seat on at once; leaving a waiting place just removes it', async () => {
        const { tier, holders } = await soldOutTier(1);
        const a = await join('A', tier); const b = await join('B', tier); await join('C', tier);
        await s.bookingService.cancel('holder-0', holders[0].reference);
        await s.waitlistService.leave('A', a.id);
        assert.equal((await s.waitlistService.listMine('B'))[0].status, 'offered');
        assert.deepEqual([(await tierNow(tier.id)).sold, (await tierNow(tier.id)).held], [0, 1]);
        const cEntry = (await s.waitlistService.listMine('C'))[0];
        await s.waitlistService.leave('C', cEntry.id);
        assert.deepEqual(await s.waitlistService.listMine('C'), []);
        assert.equal(await errorCode(s.waitlistService.leave('A', a.id)), 'INVALID_STATE');
        assert.ok(b.id);
      });

      test('two seats freed at once are offered to the first TWO people, in order', async () => {
        const { tier, holders } = await soldOutTier(2, 2);
        await join('A', tier); await join('B', tier); await join('C', tier);
        await s.bookingService.cancel('holder-0', holders[0].reference); // frees 2 seats
        const statuses = await Promise.all(['A', 'B', 'C'].map(async (u) => (await s.waitlistService.listMine(u))[0].status));
        assert.deepEqual(statuses, ['offered', 'offered', 'waiting']);
        assert.deepEqual([(await tierNow(tier.id)).sold, (await tierNow(tier.id)).held], [0, 2]);
      });

      test('STRICT ORDER: a person wanting 2 seats at the front is not skipped when only 1 seat is free', async () => {
        const { tier } = await makeEvent({ capacity: 3 });
        const x = await bookAndPay('x', tier, 1); await bookAndPay('y', tier, 1); const z = await bookAndPay('z', tier, 1);
        await join('A', tier, 2); await join('B', tier, 1);
        await s.bookingService.cancel('x', x.reference); // 1 seat free: A needs 2, so nobody is offered yet
        assert.equal((await s.waitlistService.listMine('A'))[0].status, 'waiting');
        assert.equal((await s.waitlistService.listMine('B'))[0].status, 'waiting');
        await s.bookingService.cancel('z', z.reference); // now 2 seats free: A is offered both
        assert.equal((await s.waitlistService.listMine('A'))[0].status, 'offered');
        assert.equal((await s.waitlistService.listMine('B'))[0].status, 'waiting');
        assert.equal((await tierNow(tier.id)).held, 2);
      });

      test('seats freed by an EXPIRED unpaid booking are offered to the waitlist too', async () => {
        const { tier } = await makeEvent({ capacity: 1 });
        await book('slowpoke', tier, 1);
        await join('A', tier);
        clock.advance(HOLD * 1000 + 1);
        assert.equal((await s.maintenance.runOnce()).expiredBookings, 1);
        assert.equal((await s.waitlistService.listMine('A'))[0].status, 'offered');
        assert.deepEqual([(await tierNow(tier.id)).sold, (await tierNow(tier.id)).held], [0, 1]);
      });

      test('accept and expiry at the same moment: exactly one wins and the seat count stays right', async () => {
        const { tier, holders } = await soldOutTier(1);
        const entry = await join('A', tier); await join('B', tier);
        await s.bookingService.cancel('holder-0', holders[0].reference);
        clock.advance(OFFER * 1000 - 1); // the offer is still valid...
        const accepting = s.waitlistService.accept('A', entry.id);
        clock.advance(2);                // ...but time passes while the job also runs
        await Promise.allSettled([accepting, s.maintenance.runOnce()]);
        const t = await tierNow(tier.id);
        assert.equal(t.sold + t.held, 1, 'exactly one seat is in use, never 0 or 2');
        await invariant(tier.id);
      });

      test('50 cancels and bookings mixed at once never break the seat invariant', async () => {
        const { tier } = await makeEvent({ capacity: 5 });
        const paid = [];
        for (let i = 0; i < 5; i += 1) paid.push(await bookAndPay(`u${i}`, tier, 1));
        for (let i = 0; i < 6; i += 1) await join(`w${i}`, tier);
        await Promise.allSettled([
          ...paid.map((b, i) => s.bookingService.cancel(`u${i}`, b.reference)),
          ...paid.map((b, i) => s.bookingService.cancel(`u${i}`, b.reference)),
          ...Array.from({ length: 20 }, (_, i) => book(`n${i}`, tier, 1)),
          s.maintenance.runOnce(), s.maintenance.runOnce(),
        ]);
        await invariant(tier.id);
        const offered = (await Promise.all(Array.from({ length: 6 }, (_, i) => s.waitlistService.listMine(`w${i}`)))).flat().filter((e) => e.status === 'offered');
        assert.ok(offered.length <= 5);
      });

      test('the maintenance timer starts, never overlaps itself, and stops', async () => {
        let calls = 0; let release;
        const gate = new Promise((resolve) => { release = resolve; });
        const job = (await import('../src/jobs/maintenance.js')).createMaintenance({
          bookingService: { expireDueBookings: async () => { calls += 1; await gate; return 0; } },
          seatService: { expireDueOffers: async () => 0 },
          logger: { error() {} },
        });
        const stop = job.start(5);
        await new Promise((r) => setTimeout(r, 40));
        assert.equal(calls, 1, 'a slow run is not started a second time');
        release();
        await new Promise((r) => setTimeout(r, 30));
        stop();
        const seen = calls;
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(calls, seen, 'after stop() it no longer runs');
      });
    });
  });
}

// ---------- an OLD database (from Build 7) is upgraded ----------
test('migration: a Build 7 database gets the Build 8 columns and its unpaid bookings expire', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { DatabaseSync } = await import('node:sqlite');
  const dir = mkdtempSync(path.join(tmpdir(), 'ticketing-'));
  const file = path.join(dir, 'b7.db');
  try {
    const old = new DatabaseSync(file);
    old.exec(`
      CREATE TABLE events (id TEXT PRIMARY KEY, organizer_id TEXT NOT NULL, title TEXT NOT NULL, city TEXT NOT NULL, venue TEXT NOT NULL, starts_at TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE ticket_tiers (id TEXT PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events (id), name TEXT NOT NULL, price_cents INTEGER NOT NULL, capacity INTEGER NOT NULL, sold INTEGER NOT NULL DEFAULT 0, CHECK (sold >= 0 AND sold <= capacity));
      CREATE TABLE bookings (id TEXT PRIMARY KEY, reference TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL, event_id TEXT NOT NULL, tier_id TEXT NOT NULL, quantity INTEGER NOT NULL, total_cents INTEGER NOT NULL, status TEXT NOT NULL, charge_id TEXT, created_at TEXT NOT NULL);
      INSERT INTO events VALUES ('e1','o','T','C','V','2027-03-20T17:00:00Z','PUBLISHED','2026-01-01T00:00:00Z');
      INSERT INTO ticket_tiers VALUES ('t1','e1','G',100,5,2);
      INSERT INTO bookings VALUES ('b1','AAAAAA','u','e1','t1',2,200,'pending',NULL,'2026-01-01T00:00:00.000Z');
    `);
    old.close();

    const repo = createSqliteRepository(openDatabase(file));
    assert.equal((await repo.getTier('t1')).held, 0);
    const [expired] = await repo.listExpiredPendingBookings('2026-12-01T00:00:00.000Z');
    assert.equal(expired.reference, 'AAAAAA', 'the old unpaid booking is picked up for expiry');
    repo.close();
    openDatabase(file).close(); // opening again must not fail
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
