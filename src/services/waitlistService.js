import { DomainError } from '../domain/errors.js';
import { newId } from '../domain/ids.js';
import { requireText } from '../domain/validation.js';
import { validateQuantity, seatsLeft } from '../domain/rules.js';
import { createPendingBooking } from './bookingFactory.js';

// The waitlist: join, see my places, accept an offer, leave.
export function createWaitlistService({ repo, clock, seatService, holdSeconds }) {
  async function loadEntry(id) {
    const entry = await repo.getWaitlistEntry(id);
    if (!entry) throw new DomainError('NOT_FOUND', 'Waitlist entry not found');
    return entry;
  }
  function assertOwner(entry, userId) {
    if (entry.userId !== userId) throw new DomainError('FORBIDDEN', 'This waitlist place belongs to someone else');
  }

  return {
    // S11
    async join(userId, { tierId, quantity = 1 } = {}) {
      requireText(tierId, 'tierId');
      validateQuantity(quantity);
      const tier = await repo.getTier(tierId);
      if (!tier) throw new DomainError('NOT_FOUND', `Tier ${tierId} not found`);
      const event = await repo.getEvent(tier.eventId);
      if (event.status !== 'PUBLISHED') throw new DomainError('INVALID_STATE', 'This event is not open for booking');

      // If the seats are there, there is nothing to wait for: just book them.
      if (seatsLeft(tier) >= quantity) {
        throw new DomainError('NOT_SOLD_OUT', 'This tier still has seats. Book them instead of joining the waitlist');
      }
      // (a repeat join is refused by the repository, even for two requests at the same moment)
      const entry = await repo.insertWaitlistEntry({
        id: newId(), tierId, eventId: tier.eventId, userId, quantity,
        status: 'waiting', createdAt: new Date(clock.now()).toISOString(),
      });
      const line = await repo.listWaitingEntries(tierId);
      return { ...entry, position: line.findIndex((e) => e.id === entry.id) + 1 };
    },

    // My waiting places and offers (with names for display). An offer whose time is up is closed first.
    async listMine(userId) {
      let entries = await repo.listWaitlistByUser(userId);
      for (const entry of entries) {
        if (entry.status === 'offered' && seatService.isDue(entry)) await seatService.expireOffer(entry);
      }
      entries = (await repo.listWaitlistByUser(userId)).filter((e) => ['waiting', 'offered', 'expired'].includes(e.status));
      return Promise.all(entries.map(async (entry) => {
        const [event, tier] = await Promise.all([repo.getEvent(entry.eventId), repo.getTier(entry.tierId)]);
        let position;
        if (entry.status === 'waiting') {
          position = (await repo.listWaitingEntries(entry.tierId)).findIndex((e) => e.id === entry.id) + 1;
        }
        return { ...entry, eventTitle: event?.title, tierName: tier?.name, priceCents: tier?.priceCents, ...(position ? { position } : {}) };
      }));
    },

    // S12: accept an offer. The held seats become a PENDING booking that must still be paid.
    async accept(userId, entryId) {
      const entry = await loadEntry(entryId);
      assertOwner(entry, userId);

      // An offer whose time has run out is closed now, and the seats move on.
      if (entry.status === 'offered' && seatService.isDue(entry)) {
        await seatService.expireOffer(entry);
        throw new DomainError('OFFER_EXPIRED', 'This offer has expired and the seats were passed to the next person');
      }
      if (entry.status === 'expired') throw new DomainError('OFFER_EXPIRED', 'This offer has expired');
      if (entry.status !== 'offered') throw new DomainError('INVALID_STATE', `There is no open offer to accept (status: ${entry.status})`);

      // Claim the offer FIRST (only one of "accept" and "expire" can win this move).
      if (!(await repo.transitionWaitlistEntry(entry.id, 'offered', 'accepted'))) {
        throw new DomainError('OFFER_EXPIRED', 'This offer is no longer available');
      }
      // The held seats become sold seats in one atomic step.
      if (!(await repo.convertHold(entry.tierId, entry.quantity))) {
        throw new Error(`Held seats missing for waitlist entry ${entry.id}`); // a bug in OUR code, not bad input
      }
      const tier = await repo.getTier(entry.tierId);
      try {
        const booking = await createPendingBooking({ repo, clock, holdSeconds, userId, tier, quantity: entry.quantity });
        await repo.transitionWaitlistEntry(entry.id, 'accepted', 'accepted', { bookingReference: booking.reference });
        return booking;
      } catch (err) {
        // The booking could not be saved: give the seats back and pass them on.
        await repo.releaseSeats(entry.tierId, entry.quantity);
        await seatService.offerSeats(entry.tierId);
        throw err;
      }
    },

    // Leave the line, or turn an offer down. Seats that were held for the offer pass to the next person.
    async leave(userId, entryId) {
      const entry = await loadEntry(entryId);
      assertOwner(entry, userId);
      if (entry.status === 'waiting') {
        if (!(await repo.transitionWaitlistEntry(entry.id, 'waiting', 'left'))) throw new DomainError('INVALID_STATE', 'Your place changed; please try again');
      } else if (entry.status === 'offered') {
        if (!(await seatService.expireOffer(entry, 'left'))) throw new DomainError('INVALID_STATE', 'Your place changed; please try again');
      } else {
        throw new DomainError('INVALID_STATE', `You cannot leave a place that is ${entry.status}`);
      }
      return repo.getWaitlistEntry(entry.id);
    },
  };
}
