import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { openDatabase } from '../src/db/connection.js';
import { createBookingService } from '../src/services/bookingService.js';
import { createWaitlistService } from '../src/services/waitlistService.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';
import { createFakeClock } from '../src/lib/clock.js';

const MIN = 60 * 1000;
const EVENT_START = '2026-12-20T17:00:00.000Z';
const START_AT = '2026-12-01T09:00:00.000Z'; // 19 days before the event

// The same checks run against BOTH repositories.
const repositories = [
  ['memory', () => createMemoryRepository()],
  ['sqlite', () => createSqliteRepository(openDatabase(':memory:'))],
];

// The two services are wired exactly like src/http/app.js wires them.
async function setup(makeRepo, capacity = 1) {
  const repo = makeRepo();
  await repo.insertEvent({
    id: 'e1', organizerId: 'org1', title: 'Show', city: 'Lagos', venue: 'Hall',
    startsAt: EVENT_START, status: 'PUBLISHED', createdAt: START_AT,
  });
  await repo.insertTier({ id: 't1', eventId: 'e1', name: 'General', priceCents: 5000, capacity, sold: 0 });
  const clock = createFakeClock(START_AT);
  const nowFn = () => clock.now().getTime();
  const gateway = createMockPaymentGateway();
  let bookings;
  const waitlist = createWaitlistService({ repo, now: nowFn, expireOverdue: () => bookings.expireOverdue() });
  bookings = createBookingService({ repo, gateway, now: nowFn, onSeatsReleased: (tierId) => waitlist.promote(tierId) });
  return { repo, clock, bookings, waitlist };
}

const book = (ctx, userId, quantity = 1) => ctx.bookings.book(userId, { eventId: 'e1', tierId: 't1', quantity });
const join = (ctx, userId, quantity = 1) => ctx.waitlist.join(userId, { eventId: 'e1', tierId: 't1', quantity });
const sold = async (ctx) => (await ctx.repo.getTier('t1')).sold;
const entryOf = async (ctx, userId) => (await ctx.waitlist.listForUser(userId))[0];
const bookingOf = async (ctx, entry) => ctx.repo.getBookingByReference(entry.bookingReference);

for (const [name, make] of repositories) {
  test(`${name}: you cannot join while enough tickets are available`, async () => {
    const ctx = await setup(make, 2);
    await book(ctx, 'u1', 1); // 1 seat left
    await assert.rejects(join(ctx, 'w1', 1), { code: 'INVALID_STATE' });
    const entry = await join(ctx, 'w1', 2); // 2 are wanted but only 1 is left: allowed
    assert.equal(entry.status, 'waiting');
    assert.equal(entry.position, 1);
  });

  test(`${name}: a sold-out tier has a line; joining twice and bad input are refused`, async () => {
    const ctx = await setup(make, 1);
    await book(ctx, 'u1');
    const first = await join(ctx, 'w1');
    const second = await join(ctx, 'w2');
    assert.equal(first.position, 1);
    assert.equal(second.position, 2);
    await assert.rejects(join(ctx, 'w1'), { code: 'ALREADY_ON_WAITLIST' });
    await assert.rejects(join(ctx, 'w3', 0), { code: 'VALIDATION' });
    await assert.rejects(ctx.waitlist.join('w3', { eventId: 'e1', tierId: 'nope', quantity: 1 }), { code: 'NOT_FOUND' });
    assert.equal((await ctx.waitlist.listForUser('w1')).length, 1);
  });

  test(`${name}: a freed seat is offered to the first in line and held in a pending booking`, async () => {
    const ctx = await setup(make, 2);
    const a = await book(ctx, 'u1');
    await book(ctx, 'u2'); // sold out
    await join(ctx, 'w1');
    await join(ctx, 'w2');

    await ctx.bookings.cancel('u1', a.reference); // one seat comes back

    const offer = await entryOf(ctx, 'w1');
    assert.equal(offer.status, 'offered');
    assert.equal(offer.offerExpiresAt, '2026-12-01T09:30:00.000Z');
    const held = await bookingOf(ctx, offer);
    assert.equal(held.status, 'pending');
    assert.equal(held.userId, 'w1');
    assert.equal(held.quantity, 1);
    assert.equal(held.expiresAt, offer.offerExpiresAt);
    assert.equal(await sold(ctx), 2); // the seat is held for w1, not up for grabs
    assert.equal((await entryOf(ctx, 'w2')).position, 1);
    await assert.rejects(book(ctx, 'x1'), { code: 'SOLD_OUT' }); // nobody can jump the line
  });

  test(`${name}: strictly first come first served: nobody skips ahead of someone who needs more seats`, async () => {
    const ctx = await setup(make, 3);
    const big = await book(ctx, 'u1', 2);
    const small = await book(ctx, 'u2', 1);
    await join(ctx, 'w1', 2); // needs 2
    await join(ctx, 'w2', 1); // needs 1

    await ctx.bookings.cancel('u2', small.reference); // 1 seat free: not enough for w1
    assert.equal((await entryOf(ctx, 'w1')).status, 'waiting');
    assert.equal((await entryOf(ctx, 'w2')).position, 2); // w2 did NOT skip ahead
    assert.equal(await sold(ctx), 2);

    await ctx.bookings.cancel('u1', big.reference); // 3 seats free: both are offered, w1 first
    assert.equal((await entryOf(ctx, 'w1')).status, 'offered');
    assert.equal((await entryOf(ctx, 'w2')).status, 'offered');
    assert.equal(await sold(ctx), 3);
  });

  test(`${name}: an offer that is not paid in time passes to the next person`, async () => {
    const ctx = await setup(make, 1);
    const a = await book(ctx, 'u1');
    await join(ctx, 'w1');
    await join(ctx, 'w2');
    await ctx.bookings.cancel('u1', a.reference); // w1 is offered the seat at 09:00
    const offer1 = await entryOf(ctx, 'w1');
    assert.equal(offer1.status, 'offered');

    ctx.clock.advance(30 * MIN - 1); // one millisecond before the offer runs out
    assert.equal(await ctx.bookings.expireOverdue(), 0);
    assert.equal((await entryOf(ctx, 'w1')).status, 'offered');
    assert.equal((await entryOf(ctx, 'w2')).status, 'waiting');

    ctx.clock.advance(1); // exactly on time: the offer is over
    assert.equal(await ctx.bookings.expireOverdue(), 1);
    assert.equal((await bookingOf(ctx, offer1)).status, 'cancelled');
    assert.equal((await entryOf(ctx, 'w1')).status, 'expired');
    const offer2 = await entryOf(ctx, 'w2');
    assert.equal(offer2.status, 'offered');
    assert.equal(offer2.offerExpiresAt, '2026-12-01T10:00:00.000Z'); // a fresh 30 minutes from 09:30
    assert.equal(await sold(ctx), 1); // still held, now for w2

    // Someone whose offer ran out may join the line again.
    const again = await join(ctx, 'w1');
    assert.equal(again.status, 'waiting');
    assert.equal(again.position, 1);
  });

  test(`${name}: paying the offer claims it and the seat is never passed on`, async () => {
    const ctx = await setup(make, 1);
    const a = await book(ctx, 'u1');
    await join(ctx, 'w1');
    await join(ctx, 'w2');
    await ctx.bookings.cancel('u1', a.reference);
    const offer = await entryOf(ctx, 'w1');

    await ctx.bookings.pay('w1', offer.bookingReference);
    assert.equal((await entryOf(ctx, 'w1')).status, 'claimed');

    ctx.clock.advance(60 * MIN);
    assert.equal(await ctx.bookings.expireOverdue(), 0); // a paid booking never expires
    assert.equal((await entryOf(ctx, 'w2')).status, 'waiting');
    assert.equal((await entryOf(ctx, 'w2')).position, 1);
    assert.equal(await sold(ctx), 1);
  });

  test(`${name}: declining an offer (cancelling its booking) passes the seat on at once`, async () => {
    const ctx = await setup(make, 1);
    const a = await book(ctx, 'u1');
    await join(ctx, 'w1');
    await join(ctx, 'w2');
    await ctx.bookings.cancel('u1', a.reference);
    const offer = await entryOf(ctx, 'w1');

    await ctx.bookings.cancel('w1', offer.bookingReference);
    assert.equal((await entryOf(ctx, 'w1')).status, 'expired');
    assert.equal((await entryOf(ctx, 'w2')).status, 'offered');
    assert.equal(await sold(ctx), 1);
  });

  test(`${name}: a refunded paid booking frees its seats for the waitlist`, async () => {
    const ctx = await setup(make, 1);
    const a = await book(ctx, 'u1');
    await ctx.bookings.pay('u1', a.reference);
    await join(ctx, 'w1');

    const refunded = await ctx.bookings.cancel('u1', a.reference); // 19 days ahead: full refund
    assert.equal(refunded.status, 'refunded');
    assert.equal((await entryOf(ctx, 'w1')).status, 'offered');
    assert.equal(await sold(ctx), 1);
  });

  test(`${name}: leaving the line: waiting people can leave, others cannot, nobody can leave for someone else`, async () => {
    const ctx = await setup(make, 1);
    const a = await book(ctx, 'u1');
    const w1 = await join(ctx, 'w1');
    const w2 = await join(ctx, 'w2');
    await join(ctx, 'w3');

    await assert.rejects(ctx.waitlist.leave('w9', w1.id), { code: 'FORBIDDEN' });
    await assert.rejects(ctx.waitlist.leave('w2', 'nope'), { code: 'NOT_FOUND' });
    const left = await ctx.waitlist.leave('w2', w2.id);
    assert.equal(left.status, 'left');
    await assert.rejects(ctx.waitlist.leave('w2', w2.id), { code: 'INVALID_STATE' }); // already left
    assert.equal((await entryOf(ctx, 'w3')).position, 2); // w3 moved up behind w1

    await ctx.bookings.cancel('u1', a.reference); // w1 is offered the seat
    await assert.rejects(ctx.waitlist.leave('w1', w1.id), { code: 'INVALID_STATE' }); // an offer is declined by cancelling the booking
    assert.equal((await entryOf(ctx, 'w1')).status, 'offered');
  });

  test(`${name}: two promotions at the same moment make only one offer`, async () => {
    const ctx = await setup(make, 1);
    const a = await book(ctx, 'u1');
    await join(ctx, 'w1');
    await join(ctx, 'w2');
    // Free the seat WITHOUT telling the waitlist, then race two promotions.
    await ctx.repo.transitionBooking(a.reference, 'pending', 'cancelled');
    await ctx.repo.releaseSeats('t1', 1);

    const results = await Promise.all([ctx.waitlist.promote('t1'), ctx.waitlist.promote('t1')]);
    assert.equal(results[0] + results[1], 1);
    assert.equal(await sold(ctx), 1);
    assert.equal((await ctx.repo.listBookingsByUser('w1')).length, 1);
    assert.equal((await ctx.repo.listBookingsByUser('w2')).length, 0);
  });

  test(`${name}: once the event has started, freed seats are not offered`, async () => {
    const ctx = await setup(make, 1);
    const a = await book(ctx, 'u1');
    await join(ctx, 'w1');
    ctx.clock.set(EVENT_START);
    await ctx.bookings.cancel('u1', a.reference);
    assert.equal((await entryOf(ctx, 'w1')).status, 'waiting');
    assert.equal((await ctx.repo.listBookingsByUser('w1')).length, 0);
    await assert.rejects(join(ctx, 'w2'), { code: 'INVALID_STATE' }); // and nobody can join any more
  });

  test(`${name}: joining first lets overdue holds go back on sale, so you are told to book directly`, async () => {
    const ctx = await setup(make, 1);
    await book(ctx, 'u1');
    ctx.clock.advance(15 * MIN); // u1's unpaid hold has run out
    await assert.rejects(join(ctx, 'w1'), { code: 'INVALID_STATE' });
    assert.equal(await sold(ctx), 0);
  });
}
