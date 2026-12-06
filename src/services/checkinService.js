import { DomainError } from '../domain/errors.js';
import { requireText } from '../domain/validation.js';
import { BOOKING_STATES } from '../domain/bookingStateMachine.js';
import { verifyTicket } from '../lib/ticketToken.js';

// Checking tickets in at the door. The order of the checks matters:
//   1. Are you allowed to check in THIS event?    (authorization)   -> FORBIDDEN
//   2. Is the code genuine?                        (signature)      -> INVALID_TICKET
//   3. Is it for this event, and is it still good? (database state) -> WRONG_EVENT, TICKET_CANCELLED, ...
//   4. Admit exactly one person                    (atomic update)  -> ALREADY_CHECKED_IN for the second
export function createCheckinService({ repo, clock, ticketSecret }) {
  function describeFirstUse(booking) {
    return new DomainError(
      'ALREADY_CHECKED_IN',
      `This ticket was already used at ${booking.checkedInAt}`,
      { reference: booking.reference, checkedInAt: booking.checkedInAt },
    );
  }

  // The error that explains why a booking in this status cannot be admitted.
  function refusalFor(booking) {
    switch (booking.status) {
      case BOOKING_STATES.CHECKED_IN: return describeFirstUse(booking);
      case BOOKING_STATES.CANCELLED:
      case BOOKING_STATES.REFUNDED: return new DomainError('TICKET_CANCELLED', 'This booking was cancelled or refunded, so the ticket is no longer valid');
      default: return new DomainError('TICKET_NOT_PAID', 'This booking has not been paid, so it is not a valid ticket');
    }
  }

  return {
    async admit(staffUser, { eventId, code } = {}) {
      requireText(eventId, 'eventId');
      if (typeof code !== 'string') throw new DomainError('VALIDATION', 'code must be text');

      // 1. Only staff assigned to this event by its organizer.
      if (!(await repo.isStaffAssigned(eventId, staffUser.id))) {
        throw new DomainError('FORBIDDEN', 'You are not assigned to check in this event');
      }

      // 2. The signature: edited or made-up codes stop here. (A valid-looking code for a booking
      //    that does not exist is also "invalid", so nobody can probe which references exist.)
      const { reference } = verifyTicket(code, { secret: ticketSecret });
      const booking = await repo.getBookingByReference(reference);
      if (!booking) throw new DomainError('INVALID_TICKET', 'This ticket code is not valid');

      // 3. A real ticket, but is it for THIS event and still good?
      if (booking.eventId !== eventId) throw new DomainError('WRONG_EVENT', 'This ticket is for a different event');
      if (booking.status !== BOOKING_STATES.PAID) throw refusalFor(booking);

      // 4. ADMIT: "if it is still paid, mark it checked in" as ONE atomic step. With two scans at the
      //    same moment, the database lets exactly one succeed. (Not "read it, then write it": both
      //    scanners could read "paid" before either wrote.)
      const checkedInAt = new Date(clock.now()).toISOString();
      const won = await repo.transitionBooking(reference, BOOKING_STATES.PAID, BOOKING_STATES.CHECKED_IN, { checkedInAt, checkedInBy: staffUser.id });
      if (!won) throw refusalFor(await repo.getBookingByReference(reference)); // someone else got there first

      const [tier, attendee] = await Promise.all([repo.getTier(booking.tierId), repo.getUserById(booking.userId)]);
      // The attendee's NAME is shown to the door staff here. It is not in the QR code.
      return { admitted: true, reference, quantity: booking.quantity, tierName: tier?.name, attendeeName: attendee?.name, checkedInAt };
    },
  };
}
