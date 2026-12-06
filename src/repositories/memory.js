// The in-memory repository: the ONLY place that knows how data is stored.
// Services receive it as an argument and call these async methods, so in
// Build 5 we can swap in a SQLite repository without touching the services.
//
// Every method returns COPIES (structuredClone) so a caller can never change
// stored data by accident; to save a change you must call an update method.
import { DomainError } from '../domain/errors.js';

export function createMemoryRepository() {
  const events = new Map();       // id        -> event
  const tiers = new Map();        // id        -> tier
  const bookings = new Map();     // id        -> booking
  const byReference = new Map();  // reference -> booking id (O(1) lookup)
  const waitlist = new Map();     // id        -> waitlist entry (insertion order = the line)
  const staff = new Set();        // 'eventId|userId' pairs: who may check in which event
  const users = new Map();        // id        -> user (with passwordHash)
  const userByEmail = new Map();  // email     -> user id

  const copy = (value) => (value === undefined ? undefined : structuredClone(value));
  // Updating something that does not exist is a bug in OUR code, not bad user input.
  const mustExist = (map, record, what) => {
    if (!map.has(record.id)) throw new Error(`Cannot update missing ${what} ${record.id}`);
  };

  return {
    // ----- events -----
    async insertEvent(event) { events.set(event.id, copy(event)); return copy(event); },
    async getEvent(id) { return copy(events.get(id)); },
    async updateEvent(event) { mustExist(events, event, 'event'); events.set(event.id, copy(event)); return copy(event); },
    async listEvents() { return [...events.values()].map(copy); },

    // ----- tiers -----
    async insertTier(tier) { tiers.set(tier.id, copy(tier)); return copy(tier); },
    async getTier(id) { return copy(tiers.get(id)); },
    async listTiers() { return [...tiers.values()].map(copy); },
    async listTiersByEvent(eventId) { return [...tiers.values()].filter((t) => t.eventId === eventId).map(copy); },

    // Take `quantity` seats if enough are left. The check and the change happen in
    // one step with no `await` between them, so they cannot be interleaved.
    async reserveSeats(tierId, quantity) {
      const tier = tiers.get(tierId);
      if (!tier || tier.sold + (tier.held ?? 0) + quantity > tier.capacity) return false;
      tier.sold += quantity;
      return true;
    },
    // HOLD seats for a waitlist offer (they count as taken, so nobody else can book them).
    async holdSeats(tierId, quantity) {
      const tier = tiers.get(tierId);
      if (!tier || tier.sold + (tier.held ?? 0) + quantity > tier.capacity) return false;
      tier.held = (tier.held ?? 0) + quantity;
      return true;
    },
    async releaseHold(tierId, quantity) {
      const tier = tiers.get(tierId);
      if (!tier || (tier.held ?? 0) - quantity < 0) return false;
      tier.held -= quantity;
      return true;
    },
    // An accepted offer: the held seats become sold seats in ONE step.
    async convertHold(tierId, quantity) {
      const tier = tiers.get(tierId);
      if (!tier || (tier.held ?? 0) - quantity < 0) return false;
      tier.held -= quantity;
      tier.sold += quantity;
      return true;
    },
    async releaseSeats(tierId, quantity) {
      const tier = tiers.get(tierId);
      if (!tier || tier.sold - quantity < 0) return false;
      tier.sold -= quantity;
      return true;
    },

    // ----- users -----
    async insertUser(user) {
      if (userByEmail.has(user.email)) throw new DomainError('EMAIL_TAKEN', 'That email is already registered');
      users.set(user.id, copy(user));
      userByEmail.set(user.email, user.id);
      return copy(user);
    },
    async getUserById(id) { return copy(users.get(id)); },
    async getUserByEmail(email) { return copy(users.get(userByEmail.get(email))); },

    // ----- bookings -----
    async insertBooking(booking) {
      bookings.set(booking.id, copy(booking));
      byReference.set(booking.reference, booking.id);
      return copy(booking);
    },
    // A person's own bookings, newest first.
    async listBookingsByUser(userId) {
      return [...bookings.values()].filter((b) => b.userId === userId).reverse()
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(copy);
    },
    async getBookingByReference(reference) { return copy(bookings.get(byReference.get(reference))); },
    // Change the status only if it is still `from` (same contract as the SQLite repository).
    async transitionBooking(reference, from, to, extras = {}) {
      const booking = bookings.get(byReference.get(reference));
      if (!booking || booking.status !== from) return false;
      booking.status = to;
      // Only the extras that were given are changed (null/undefined means "leave as it is").
      for (const key of ['chargeId', 'cancelReason', 'refundCents', 'checkedInAt', 'checkedInBy']) {
        if (extras[key] !== undefined && extras[key] !== null) booking[key] = extras[key];
      }
      return true;
    },
    // Unpaid bookings whose hold has run out (nowIso is an ISO time string).
    async listExpiredPendingBookings(nowIso) {
      return [...bookings.values()]
        .filter((b) => b.status === 'pending' && b.expiresAt && b.expiresAt <= nowIso)
        .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt)).map(copy);
    },
    async updateBooking(booking) { mustExist(bookings, booking, 'booking'); bookings.set(booking.id, copy(booking)); return copy(booking); },

    // ----- door staff -----
    async assignStaff(eventId, userId) { staff.add(`${eventId}|${userId}`); },
    async isStaffAssigned(eventId, userId) { return staff.has(`${eventId}|${userId}`); },
    async listStaffIdsForEvent(eventId) {
      return [...staff].filter((k) => k.startsWith(`${eventId}|`)).map((k) => k.slice(eventId.length + 1));
    },
    async listEventIdsForStaff(userId) {
      return [...staff].filter((k) => k.endsWith(`|${userId}`)).map((k) => k.slice(0, k.length - userId.length - 1));
    },

    // ----- waitlist -----
    async insertWaitlistEntry(entry) {
      for (const e of waitlist.values()) {
        if (e.tierId === entry.tierId && e.userId === entry.userId && (e.status === 'waiting' || e.status === 'offered')) {
          throw new DomainError('ALREADY_ON_WAITLIST', 'You are already on the waitlist for this tier');
        }
      }
      waitlist.set(entry.id, copy(entry));
      return copy(entry);
    },
    async getWaitlistEntry(id) { return copy(waitlist.get(id)); },
    // The people still waiting for a tier, first in line first.
    async listWaitingEntries(tierId) {
      return [...waitlist.values()].filter((e) => e.tierId === tierId && e.status === 'waiting').map(copy);
    },
    async listWaitlistByUser(userId) {
      return [...waitlist.values()].filter((e) => e.userId === userId).reverse().map(copy);
    },
    // Offers whose time has run out.
    async listExpiredOffers(nowIso) {
      return [...waitlist.values()].filter((e) => e.status === 'offered' && e.offerExpiresAt <= nowIso).map(copy);
    },
    // Change an entry's status ONLY IF it still has the status we expect (true = we made the change).
    async transitionWaitlistEntry(id, from, to, extras = {}) {
      const entry = waitlist.get(id);
      if (!entry || entry.status !== from) return false;
      entry.status = to;
      for (const key of ['offerExpiresAt', 'bookingReference']) {
        if (extras[key] !== undefined && extras[key] !== null) entry[key] = extras[key];
      }
      return true;
    },
  };
}
