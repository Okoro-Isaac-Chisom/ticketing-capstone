import { DomainError } from '../domain/errors.js';
import { newId, newReference } from '../domain/ids.js';
import { requireText } from '../domain/validation.js';
import { validateQuantity, seatsLeft } from '../domain/rules.js';
import { BOOKING_STATES } from '../domain/bookingStateMachine.js';
import { offerExpiry } from '../domain/waitlistPolicy.js';

// The waitlist. When a tier is sold out, people join the line. When seats free up, the
// person who has waited longest gets an OFFER: their seats are held in a normal pending
// booking that lasts OFFER_MINUTES. If they pay in time the offer is "claimed"; if the
// time runs out the booking is cancelled by the normal expiry, the seats are released,
// and the next person in line is offered them.
//
// The repository, the clock and expireOverdue are passed in (the same style as the other services).
// `expireOverdue` releases unpaid bookings whose time is up; it comes from the booking service.
export function createWaitlistService({ repo, now = Date.now, expireOverdue = async () => 0 }) {
  const currentTime = () => new Date(now());

  async function loadEntry(id) {
    const entry = await repo.getWaitlistEntry(id);
    if (!entry) throw new DomainError('NOT_FOUND', `Waitlist entry ${id} not found`);
    return entry;
  }

  // Bring "offered" entries up to date with what happened to their bookings.
  // A cancelled booking means the offer ran out (or was declined); a booking that moved on means it was claimed.
  async function syncOffers(tierId) {
    for (const entry of await repo.listWaitlistByTier(tierId)) {
      if (entry.status !== 'offered' || !entry.bookingReference) continue;
      const booking = await repo.getBookingByReference(entry.bookingReference);
      if (!booking) continue;
      if (booking.status === BOOKING_STATES.CANCELLED) {
        await repo.transitionWaitlist(entry.id, 'offered', 'expired');
      } else if (booking.status !== BOOKING_STATES.PENDING) {
        await repo.transitionWaitlist(entry.id, 'offered', 'claimed');
      }
    }
  }

  // Offer freed seats to the people at the front of the line. Returns how many offers were made.
  // STRICT first come, first served: if the first person wants 3 seats and only 1 is free,
  // nobody behind them is skipped ahead; the seat waits until enough are free for the first person.
  async function promote(tierId) {
    await syncOffers(tierId);
    let offers = 0;
    for (;;) {
      const waiting = (await repo.listWaitlistByTier(tierId)).find((e) => e.status === 'waiting');
      if (!waiting) break;
      const tier = await repo.getTier(tierId);
      const event = tier && await repo.getEvent(tier.eventId);
      if (!tier || !event || event.status !== 'PUBLISHED') break;
      if (Date.parse(event.startsAt) <= now()) break; // the event has started: nothing left to offer
      if (waiting.quantity > seatsLeft(tier)) break;

      // 1. Claim the entry. Only one of two simultaneous promotions can win this move.
      if (!(await repo.transitionWaitlist(waiting.id, 'waiting', 'offered'))) continue;
      // 2. Take the seats in one atomic step. If somebody just took them, put the person back in line.
      if (!(await repo.reserveSeats(tierId, waiting.quantity))) {
        await repo.transitionWaitlist(waiting.id, 'offered', 'waiting');
        break;
      }
      // 3. Hold them in a pending booking that lasts OFFER_MINUTES.
      const at = currentTime();
      const expiresAt = offerExpiry(at);
      try {
        let reference = newReference();
        while (await repo.getBookingByReference(reference)) reference = newReference();
        const booking = await repo.insertBooking({
          id: newId(),
          reference,
          userId: waiting.userId,
          eventId: waiting.eventId,
          tierId,
          quantity: waiting.quantity,
          totalCents: tier.priceCents * waiting.quantity, // whole cents, integer math
          status: BOOKING_STATES.PENDING,
          createdAt: at.toISOString(),
          expiresAt,
        });
        await repo.transitionWaitlist(waiting.id, 'offered', 'offered', {
          bookingReference: booking.reference,
          offerExpiresAt: expiresAt,
        });
        offers += 1;
      } catch (err) {
        // The booking was not saved: give the seats back and put the person back in line.
        await repo.releaseSeats(tierId, waiting.quantity);
        await repo.transitionWaitlist(waiting.id, 'offered', 'waiting');
        throw err;
      }
    }
    return offers;
  }

  // Where is this person in the line? 1 = next. Only people who are still "waiting" count.
  async function positionOf(entry) {
    if (entry.status !== 'waiting') return null;
    const line = (await repo.listWaitlistByTier(entry.tierId)).filter((e) => e.status === 'waiting');
    return line.findIndex((e) => e.id === entry.id) + 1;
  }

  async function describe(entry) {
    const position = await positionOf(entry);
    return position === null ? entry : { ...entry, position };
  }

  return {
    promote,

    // Join the line for a tier that cannot give you the quantity you want right now.
    async join(userId, { eventId, tierId, quantity } = {}) {
      requireText(eventId, 'eventId');
      requireText(tierId, 'tierId');
      validateQuantity(quantity);

      const event = await repo.getEvent(eventId);
      if (!event) throw new DomainError('NOT_FOUND', `Event ${eventId} not found`);
      if (event.status !== 'PUBLISHED') {
        throw new DomainError('INVALID_STATE', 'You can only join the waitlist of a published event');
      }
      const tier = await repo.getTier(tierId);
      if (!tier || tier.eventId !== eventId) throw new DomainError('NOT_FOUND', `Tier ${tierId} not found`);
      if (Date.parse(event.startsAt) <= now()) {
        throw new DomainError('INVALID_STATE', 'This event has already started');
      }

      await expireOverdue(); // seats held by unpaid bookings that ran out of time go back first
      const latest = await repo.getTier(tierId);
      if (quantity <= seatsLeft(latest)) {
        throw new DomainError('INVALID_STATE', 'Enough tickets are available right now, so book them directly');
      }

      const entry = await repo.insertWaitlistEntry({
        id: newId(), eventId, tierId, userId, quantity,
        status: 'waiting', joinedAt: currentTime().toISOString(),
      });
      // If seats were freed a moment ago, the new entry may already be able to get them.
      await promote(tierId);
      return describe(await repo.getWaitlistEntry(entry.id));
    },

    // Leave the line. Only a person who is still waiting can leave; an offer is declined by
    // cancelling the booking that holds the seats.
    async leave(userId, id) {
      const entry = await loadEntry(id);
      if (entry.userId !== userId) throw new DomainError('FORBIDDEN', 'This waitlist entry belongs to someone else');
      if (entry.status === 'offered') {
        throw new DomainError('INVALID_STATE', 'You have an offer: pay for it, or cancel the booking that holds your seats');
      }
      if (entry.status !== 'waiting') throw new DomainError('INVALID_STATE', `This entry is already ${entry.status}`);
      if (!(await repo.transitionWaitlist(id, 'waiting', 'left'))) {
        throw new DomainError('INVALID_STATE', 'This entry changed; please try again');
      }
      return repo.getWaitlistEntry(id);
    },

    // A person's OWN entries, newest first, with their place in the line.
    async listForUser(userId) {
      await expireOverdue(); // so an offer that ran out is passed on before we show anything
      const tierIds = new Set((await repo.listWaitlistByUser(userId)).map((e) => e.tierId));
      for (const tierId of tierIds) await syncOffers(tierId);
      const entries = await repo.listWaitlistByUser(userId);
      return Promise.all(entries.map(describe));
    },
  };
}
