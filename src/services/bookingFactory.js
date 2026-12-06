import { newId, newReference } from '../domain/ids.js';
import { BOOKING_STATES } from '../domain/bookingStateMachine.js';

// Makes a PENDING booking that must be paid before `expiresAt`. Shared by normal booking and
// by accepting a waitlist offer, so both create bookings in exactly the same way.
// The caller has ALREADY secured the seats (reserved them, or converted a hold).
export async function createPendingBooking({ repo, clock, holdSeconds, userId, tier, quantity }) {
  let reference = newReference();
  while (await repo.getBookingByReference(reference)) reference = newReference(); // avoid a clash

  const nowMs = clock.now();
  return repo.insertBooking({
    id: newId(),
    reference,
    userId,
    eventId: tier.eventId,
    tierId: tier.id,
    quantity,
    totalCents: tier.priceCents * quantity, // whole cents, integer maths
    status: BOOKING_STATES.PENDING,
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + holdSeconds * 1000).toISOString(),
    refundCents: 0,
  });
}
