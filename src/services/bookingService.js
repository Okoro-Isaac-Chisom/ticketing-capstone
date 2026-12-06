import { DomainError } from '../domain/errors.js';
import { requireText } from '../domain/validation.js';
import { validateQuantity, seatsLeft } from '../domain/rules.js';
import { BOOKING_STATES, assertTransition } from '../domain/bookingStateMachine.js';
import { calculateRefund } from '../domain/refundPolicy.js';
import { createPendingBooking } from './bookingFactory.js';

// Use cases for bookings. The repository, the payment gateway, the clock and the seat service
// are passed in, so tests can control all of them.
//
// A recurring idea below is COMPARE-AND-SET: "move the booking from X to Y, but ONLY IF it is
// still X". When two requests race, exactly one wins the move, and only the winner goes on to
// release seats or move money. That is how seats are released once and refunds are paid once.
export function createBookingService({ repo, gateway, clock, seatService, holdSeconds, issueTicket = () => undefined }) {
  async function loadBooking(reference) {
    const booking = await repo.getBookingByReference(reference);
    if (!booking) throw new DomainError('NOT_FOUND', `Booking ${reference} not found`);
    return booking;
  }

  // A booking can only be used by the person who made it.
  function assertOwner(booking, userId) {
    if (booking.userId !== userId) throw new DomainError('FORBIDDEN', 'This booking belongs to someone else');
  }

  // A PAID booking carries its signed ticket code (for the QR image). Other statuses have none.
  const withTicket = (booking) => {
    const ticketCode = booking.status === BOOKING_STATES.PAID ? issueTicket(booking) : undefined;
    return ticketCode ? { ...booking, ticketCode } : booking;
  };

  // An unpaid booking whose hold has run out (exactly at expiresAt counts as expired).
  const isExpired = (b) => b.status === BOOKING_STATES.PENDING && b.expiresAt && clock.now() >= Date.parse(b.expiresAt);

  // Cancel an unpaid booking whose hold ran out: seats are released ONCE and offered on to the waitlist.
  // Returns true only for the caller that really made the change.
  async function expireBooking(booking) {
    const won = await repo.transitionBooking(booking.reference, BOOKING_STATES.PENDING, BOOKING_STATES.CANCELLED, { cancelReason: 'expired' });
    if (!won) return false;
    await repo.releaseSeats(booking.tierId, booking.quantity);
    await seatService.offerSeats(booking.tierId);
    return true;
  }

  // Run by the maintenance job.
  async function expireDueBookings() {
    const due = await repo.listExpiredPendingBookings(new Date(clock.now()).toISOString());
    let expired = 0;
    for (const booking of due) {
      if (await expireBooking(booking)) expired += 1;
    }
    return expired;
  }

  // What cancelling would do RIGHT NOW (shown to the person before they confirm).
  async function quoteCancel(booking) {
    if (booking.status === BOOKING_STATES.CANCELLED || booking.status === BOOKING_STATES.REFUNDED) {
      throw new DomainError('ALREADY_CANCELLED', 'Booking is already cancelled');
    }
    if (booking.status === BOOKING_STATES.PENDING) {
      return { refundCents: 0, percent: 0 }; // nothing was paid, so nothing comes back
    }
    assertTransition(booking.status, BOOKING_STATES.CANCELLED); // checked-in tickets cannot be cancelled
    const event = await repo.getEvent(booking.eventId);
    return calculateRefund({ amountCents: booking.totalCents, startsAt: event.startsAt, now: clock.now() }); // may throw EVENT_STARTED
  }

  return {
    expireDueBookings,

    // S06 + S08: the seats are taken by ONE atomic repository call (reserveSeats). We never read,
    // check and then save: another request could slip in between and both would get the last seat.
    async book(userId, { eventId, tierId, quantity } = {}) {
      requireText(eventId, 'eventId');
      requireText(tierId, 'tierId');
      validateQuantity(quantity);

      const event = await repo.getEvent(eventId);
      if (!event) throw new DomainError('NOT_FOUND', `Event ${eventId} not found`);
      if (event.status !== 'PUBLISHED') {
        throw new DomainError('INVALID_STATE', 'Tickets can only be booked for a published event');
      }
      const tier = await repo.getTier(tierId);
      if (!tier || tier.eventId !== eventId) throw new DomainError('NOT_FOUND', `Tier ${tierId} not found`);

      // Win the seats or lose them: no in-between. (Seats held for waitlist offers are not available.)
      if (!(await repo.reserveSeats(tierId, quantity))) {
        const latest = await repo.getTier(tierId); // only used for a helpful message
        throw new DomainError('SOLD_OUT', `Only ${seatsLeft(latest)} ticket(s) left in ${tier.name}`);
      }
      try {
        return await createPendingBooking({ repo, clock, holdSeconds, userId, tier, quantity });
      } catch (err) {
        await repo.releaseSeats(tierId, quantity); // the booking was not saved, so give the seats back
        throw err;
      }
    },

    // S07 + S10. mockCard is "success" (default) or "declined". It is NOT a card number.
    async pay(userId, reference, { mockCard = 'success' } = {}) {
      if (mockCard !== 'success' && mockCard !== 'declined') {
        throw new DomainError('VALIDATION', 'mockCard must be "success" or "declined"');
      }
      const booking = await loadBooking(reference);
      assertOwner(booking, userId);

      // The hold ran out: close the booking now (even if the maintenance job has not run yet).
      if (isExpired(booking)) {
        await expireBooking(booking);
        throw new DomainError('BOOKING_EXPIRED', 'Your hold has expired and the seats were released. Please book again');
      }
      if (booking.status === BOOKING_STATES.CANCELLED && booking.cancelReason === 'expired') {
        throw new DomainError('BOOKING_EXPIRED', 'Your hold has expired and the seats were released. Please book again');
      }
      // Check the move BEFORE charging: a cancelled or already-paid booking never reaches the gateway.
      assertTransition(booking.status, BOOKING_STATES.PAID);

      const result = await gateway.charge({
        amountCents: booking.totalCents,
        reference: booking.reference,
        decline: mockCard === 'declined',
      });
      // A declined card throws and saves nothing: the booking stays pending, so the person can retry.
      if (!result.ok) throw new DomainError('PAYMENT_DECLINED', result.reason);

      // Only mark it paid if nobody changed it while we were charging (for example the hold expired).
      const moved = await repo.transitionBooking(reference, BOOKING_STATES.PENDING, BOOKING_STATES.PAID, { chargeId: result.chargeId });
      if (!moved) {
        // We took money for a booking that no longer exists: give it straight back.
        if (booking.totalCents > 0) await gateway.refund({ chargeId: result.chargeId, amountCents: booking.totalCents, reference });
        const now = await repo.getBookingByReference(reference);
        throw now.cancelReason === 'expired'
          ? new DomainError('BOOKING_EXPIRED', 'Your hold expired while the payment was processed. You were not charged')
          : new DomainError('INVALID_STATE', 'The booking changed while the payment was processed. You were not charged');
      }
      return withTicket(await repo.getBookingByReference(reference));
    },

    // S09: how much money would come back if this booking were cancelled now?
    async previewCancel(userId, reference) {
      const booking = await loadBooking(reference);
      assertOwner(booking, userId);
      const { refundCents, percent } = await quoteCancel(booking);
      return { reference, status: booking.status, totalCents: booking.totalCents, refundCents, percent };
    },

    // S09: cancel. An unpaid booking just releases its seats. A paid one is refunded by the policy.
    async cancel(userId, reference) {
      const booking = await loadBooking(reference);
      assertOwner(booking, userId);
      const { refundCents } = await quoteCancel(booking); // ALREADY_CANCELLED / EVENT_STARTED / INVALID_TRANSITION

      const wasPaid = booking.status === BOOKING_STATES.PAID;
      // A paid booking with a refund becomes "refunded"; with nothing to refund it is just "cancelled".
      const target = wasPaid && refundCents > 0 ? BOOKING_STATES.REFUNDED : BOOKING_STATES.CANCELLED;
      assertTransition(booking.status, target);

      // 1. CLAIM the cancellation. Only one of two simultaneous cancels wins this move.
      const won = await repo.transitionBooking(reference, booking.status, target, { refundCents });
      if (!won) {
        const now = await repo.getBookingByReference(reference);
        throw [BOOKING_STATES.CANCELLED, BOOKING_STATES.REFUNDED].includes(now.status)
          ? new DomainError('ALREADY_CANCELLED', 'Booking is already cancelled')
          : new DomainError('INVALID_STATE', 'The booking changed; please try again');
      }

      // 2. Give the money back (only the winner gets here, so it happens once).
      if (wasPaid && refundCents > 0) {
        try {
          await gateway.refund({ chargeId: booking.chargeId, amountCents: refundCents, reference });
        } catch (err) {
          // The refund failed: undo the claim so the booking is still paid and the seats are untouched.
          await repo.transitionBooking(reference, target, BOOKING_STATES.PAID, { refundCents: 0 });
          throw err;
        }
      }

      // 3. Release the seats once, then offer them to the waitlist.
      await repo.releaseSeats(booking.tierId, booking.quantity);
      await seatService.offerSeats(booking.tierId);
      return repo.getBookingByReference(reference);
    },

    // A person's OWN bookings, newest first, with the event and tier names for display.
    async listForUser(userId) {
      const bookings = await repo.listBookingsByUser(userId);
      return Promise.all(bookings.map(async (b) => {
        const [event, tier] = await Promise.all([repo.getEvent(b.eventId), repo.getTier(b.tierId)]);
        return { ...withTicket(b), eventTitle: event?.title, eventStartsAt: event?.startsAt, tierName: tier?.name };
      }));
    },

    async getBooking(userId, reference) {
      const booking = await loadBooking(reference);
      assertOwner(booking, userId);
      return withTicket(booking);
    },
  };
}
