import { newId } from '../domain/ids.js';

// What happens to seats that become free (a cancellation, a refund, an expired hold, an
// expired or declined offer): they are OFFERED to the people waiting, in order.
//
// An offer really HOLDS the seats: tier.held goes up, so they no longer count as available
// and nobody else can book them. If the person does not accept in time, the hold is
// released and the same seats are offered to the next person in line.
export function createSeatService({ repo, clock, offerSeconds }) {
  const isDue = (entry) => clock.now() >= Date.parse(entry.offerExpiresAt);

  // Offer free seats to the front of the line, as long as the first person's seats fit.
  // STRICT ORDER: if the first person wants 3 seats and only 1 is free, we wait rather than
  // skip them (otherwise someone behind them could keep jumping the queue).
  async function offerSeats(tierId) {
    for (;;) {
      const [first] = await repo.listWaitingEntries(tierId);
      if (!first) return;

      // Take the seats out of circulation. This is ONE atomic step: it fails if they are not free.
      if (!(await repo.holdSeats(tierId, first.quantity))) return;

      const offerExpiresAt = new Date(clock.now() + offerSeconds * 1000).toISOString();
      const moved = await repo.transitionWaitlistEntry(first.id, 'waiting', 'offered', { offerExpiresAt });
      if (!moved) {
        // Someone else (another call at the same moment) already dealt with this person: undo our hold.
        await repo.releaseHold(tierId, first.quantity);
      }
      // Loop: more seats may be free for the next person.
    }
  }

  // An offer ran out (or was declined): free its hold, then offer the seats onward.
  // Returns true only for the ONE caller that actually changed the offer.
  async function expireOffer(entry, newStatus = 'expired') {
    if (!(await repo.transitionWaitlistEntry(entry.id, 'offered', newStatus))) return false;
    await repo.releaseHold(entry.tierId, entry.quantity);
    await offerSeats(entry.tierId);
    return true;
  }

  // Run by the maintenance job: every offer whose time is up.
  async function expireDueOffers() {
    const due = await repo.listExpiredOffers(new Date(clock.now()).toISOString());
    let expired = 0;
    for (const entry of due) {
      if (await expireOffer(entry)) expired += 1;
    }
    return expired;
  }

  return { offerSeats, expireOffer, expireDueOffers, isDue, newEntryId: newId };
}
