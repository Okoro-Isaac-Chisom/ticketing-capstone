// The SQLite repository: same methods as memory.js, so the services do not change.
// EVERY query uses placeholders (?). We never build SQL by joining strings, so
// user input can never be run as SQL (that attack is called SQL injection).

// Rows use snake_case column names; the rest of the app uses camelCase.
const eventFromRow = (r) => r && {
  id: r.id, organizerId: r.organizer_id, title: r.title, city: r.city, venue: r.venue,
  startsAt: r.starts_at, status: r.status, createdAt: r.created_at,
};
const tierFromRow = (r) => r && {
  id: r.id, eventId: r.event_id, name: r.name, priceCents: r.price_cents, capacity: r.capacity, sold: r.sold, held: r.held,
};
const bookingFromRow = (r) => {
  if (!r) return undefined;
  const booking = {
    id: r.id, reference: r.reference, userId: r.user_id, eventId: r.event_id, tierId: r.tier_id,
    quantity: r.quantity, totalCents: r.total_cents, status: r.status, createdAt: r.created_at,
    refundCents: r.refund_cents,
  };
  // Optional fields only appear when they have a value.
  if (r.expires_at !== null) booking.expiresAt = r.expires_at;
  if (r.charge_id !== null) booking.chargeId = r.charge_id;
  if (r.cancel_reason !== null) booking.cancelReason = r.cancel_reason;
  if (r.checked_in_at !== null) booking.checkedInAt = r.checked_in_at;
  if (r.checked_in_by !== null) booking.checkedInBy = r.checked_in_by;
  return booking;
};
const waitlistFromRow = (r) => {
  if (!r) return undefined;
  const entry = {
    id: r.id, tierId: r.tier_id, eventId: r.event_id, userId: r.user_id, quantity: r.quantity,
    status: r.status, createdAt: r.created_at,
  };
  if (r.offer_expires_at !== null) entry.offerExpiresAt = r.offer_expires_at;
  if (r.booking_reference !== null) entry.bookingReference = r.booking_reference;
  return entry;
};

import { DomainError } from '../domain/errors.js';

const userFromRow = (r) => r && {
  id: r.id, name: r.name, email: r.email, role: r.role, passwordHash: r.password_hash, createdAt: r.created_at,
};

export function createSqliteRepository(db) {
  // Prepared once, reused many times (faster, and always parameterised).
  const sql = {
    insertUser: db.prepare('INSERT INTO users (id, name, email, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
    getUserById: db.prepare('SELECT * FROM users WHERE id = ?'),
    getUserByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
    listBookingsByUser: db.prepare('SELECT * FROM bookings WHERE user_id = ? ORDER BY created_at DESC, rowid DESC'),

    insertEvent: db.prepare('INSERT INTO events (id, organizer_id, title, city, venue, starts_at, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    getEvent: db.prepare('SELECT * FROM events WHERE id = ?'),
    updateEvent: db.prepare('UPDATE events SET title = ?, city = ?, venue = ?, starts_at = ?, status = ? WHERE id = ?'),
    listEvents: db.prepare('SELECT * FROM events ORDER BY rowid'),

    insertTier: db.prepare('INSERT INTO ticket_tiers (id, event_id, name, price_cents, capacity, sold, held) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    getTier: db.prepare('SELECT * FROM ticket_tiers WHERE id = ?'),
    listTiers: db.prepare('SELECT * FROM ticket_tiers ORDER BY rowid'),
    listTiersByEvent: db.prepare('SELECT * FROM ticket_tiers WHERE event_id = ? ORDER BY rowid'),
    // THE FIX for overselling: one statement that checks AND changes the count.
    reserveSeats: db.prepare('UPDATE ticket_tiers SET sold = sold + ? WHERE id = ? AND sold + held + ? <= capacity'),
    // Seats HELD for waitlist offers count as taken, so a booking can never grab them.
    holdSeats: db.prepare('UPDATE ticket_tiers SET held = held + ? WHERE id = ? AND sold + held + ? <= capacity'),
    releaseHold: db.prepare('UPDATE ticket_tiers SET held = held - ? WHERE id = ? AND held - ? >= 0'),
    convertHold: db.prepare('UPDATE ticket_tiers SET held = held - ?, sold = sold + ? WHERE id = ? AND held - ? >= 0'),
    releaseSeats: db.prepare('UPDATE ticket_tiers SET sold = sold - ? WHERE id = ? AND sold - ? >= 0'),

    insertBooking: db.prepare('INSERT INTO bookings (id, reference, user_id, event_id, tier_id, quantity, total_cents, status, charge_id, expires_at, cancel_reason, refund_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    getBookingByReference: db.prepare('SELECT * FROM bookings WHERE reference = ?'),
    updateBooking: db.prepare('UPDATE bookings SET status = ?, charge_id = ? WHERE id = ?'),
    // ONE statement: "if it is still `from`, make it `to`". Check-in relies on this being atomic.
    transitionBooking: db.prepare('UPDATE bookings SET status = ?, charge_id = COALESCE(?, charge_id), cancel_reason = COALESCE(?, cancel_reason), refund_cents = COALESCE(?, refund_cents), checked_in_at = COALESCE(?, checked_in_at), checked_in_by = COALESCE(?, checked_in_by) WHERE reference = ? AND status = ?'),
    assignStaff: db.prepare('INSERT OR IGNORE INTO staff_assignments (event_id, user_id, created_at) VALUES (?, ?, ?)'),
    isStaffAssigned: db.prepare('SELECT 1 AS yes FROM staff_assignments WHERE event_id = ? AND user_id = ?'),
    listStaffIdsForEvent: db.prepare('SELECT user_id FROM staff_assignments WHERE event_id = ? ORDER BY rowid'),
    listEventIdsForStaff: db.prepare('SELECT event_id FROM staff_assignments WHERE user_id = ? ORDER BY rowid'),
    listExpiredPendingBookings: db.prepare("SELECT * FROM bookings WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ? ORDER BY expires_at"),

    insertWaitlistEntry: db.prepare('INSERT INTO waitlist_entries (id, tier_id, event_id, user_id, quantity, status, offer_expires_at, booking_reference, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    getWaitlistEntry: db.prepare('SELECT * FROM waitlist_entries WHERE id = ?'),
    listWaitingEntries: db.prepare("SELECT * FROM waitlist_entries WHERE tier_id = ? AND status = 'waiting' ORDER BY rowid"),
    listWaitlistByUser: db.prepare('SELECT * FROM waitlist_entries WHERE user_id = ? ORDER BY rowid DESC'),
    listExpiredOffers: db.prepare("SELECT * FROM waitlist_entries WHERE status = 'offered' AND offer_expires_at <= ? ORDER BY offer_expires_at"),
    transitionWaitlistEntry: db.prepare('UPDATE waitlist_entries SET status = ?, offer_expires_at = COALESCE(?, offer_expires_at), booking_reference = COALESCE(?, booking_reference) WHERE id = ? AND status = ?'),
  };

  const missing = (what, id) => new Error(`Cannot update missing ${what} ${id}`);

  // The methods are async to match memory.js (and a future networked database),
  // even though node:sqlite itself is synchronous.
  return {
    // ----- users -----
    async insertUser(u) {
      try {
        sql.insertUser.run(u.id, u.name, u.email, u.role, u.passwordHash, u.createdAt);
      } catch (err) {
        // The UNIQUE constraint is the real guard: two signups at the same moment cannot both win.
        if (/UNIQUE constraint failed: users\.email/.test(err.message)) throw new DomainError('EMAIL_TAKEN', 'That email is already registered');
        throw err;
      }
      return userFromRow(sql.getUserById.get(u.id));
    },
    async getUserById(id) { return userFromRow(sql.getUserById.get(id)); },
    async getUserByEmail(email) { return userFromRow(sql.getUserByEmail.get(email)); },

    // ----- events -----
    async insertEvent(e) {
      sql.insertEvent.run(e.id, e.organizerId, e.title, e.city, e.venue, e.startsAt, e.status, e.createdAt);
      return eventFromRow(sql.getEvent.get(e.id));
    },
    async getEvent(id) { return eventFromRow(sql.getEvent.get(id)); },
    async updateEvent(e) {
      if (sql.updateEvent.run(e.title, e.city, e.venue, e.startsAt, e.status, e.id).changes !== 1) throw missing('event', e.id);
      return eventFromRow(sql.getEvent.get(e.id));
    },
    async listEvents() { return sql.listEvents.all().map(eventFromRow); },

    // ----- tiers -----
    async insertTier(t) {
      sql.insertTier.run(t.id, t.eventId, t.name, t.priceCents, t.capacity, t.sold, t.held ?? 0);
      return tierFromRow(sql.getTier.get(t.id));
    },
    async getTier(id) { return tierFromRow(sql.getTier.get(id)); },
    async listTiers() { return sql.listTiers.all().map(tierFromRow); },
    async listTiersByEvent(eventId) { return sql.listTiersByEvent.all(eventId).map(tierFromRow); },

    // Atomically take `quantity` seats. true = we got them, false = not enough left.
    // The database checks and updates in ONE step, so two requests can never both win the last seat.
    async reserveSeats(tierId, quantity) {
      return sql.reserveSeats.run(quantity, tierId, quantity).changes === 1;
    },
    async releaseSeats(tierId, quantity) {
      return sql.releaseSeats.run(quantity, tierId, quantity).changes === 1;
    },
    async holdSeats(tierId, quantity) { return sql.holdSeats.run(quantity, tierId, quantity).changes === 1; },
    async releaseHold(tierId, quantity) { return sql.releaseHold.run(quantity, tierId, quantity).changes === 1; },
    // An accepted offer: the held seats become sold seats in ONE statement.
    async convertHold(tierId, quantity) { return sql.convertHold.run(quantity, quantity, tierId, quantity).changes === 1; },

    // ----- bookings -----
    async insertBooking(b) {
      sql.insertBooking.run(b.id, b.reference, b.userId, b.eventId, b.tierId, b.quantity, b.totalCents, b.status, b.chargeId ?? null, b.expiresAt ?? null, b.cancelReason ?? null, b.refundCents ?? 0, b.createdAt);
      return bookingFromRow(sql.getBookingByReference.get(b.reference));
    },
    async getBookingByReference(reference) { return bookingFromRow(sql.getBookingByReference.get(reference)); },
    async listBookingsByUser(userId) { return sql.listBookingsByUser.all(userId).map(bookingFromRow); },
    async updateBooking(b) {
      if (sql.updateBooking.run(b.status, b.chargeId ?? null, b.id).changes !== 1) throw missing('booking', b.id);
      return bookingFromRow(sql.getBookingByReference.get(b.reference));
    },
    // Move a booking from one status to another ONLY IF it still has the status we expect.
    // true = we made the move, false = someone else changed it first.
    async transitionBooking(reference, from, to, { chargeId = null, cancelReason = null, refundCents = null, checkedInAt = null, checkedInBy = null } = {}) {
      return sql.transitionBooking.run(to, chargeId, cancelReason, refundCents, checkedInAt, checkedInBy, reference, from).changes === 1;
    },

    // ----- door staff -----
    async assignStaff(eventId, userId, createdAt) { sql.assignStaff.run(eventId, userId, createdAt); },
    async isStaffAssigned(eventId, userId) { return sql.isStaffAssigned.get(eventId, userId) !== undefined; },
    async listStaffIdsForEvent(eventId) { return sql.listStaffIdsForEvent.all(eventId).map((r) => r.user_id); },
    async listEventIdsForStaff(userId) { return sql.listEventIdsForStaff.all(userId).map((r) => r.event_id); },
    async listExpiredPendingBookings(nowIso) { return sql.listExpiredPendingBookings.all(nowIso).map(bookingFromRow); },

    // ----- waitlist -----
    async insertWaitlistEntry(e) {
      try {
        sql.insertWaitlistEntry.run(e.id, e.tierId, e.eventId, e.userId, e.quantity, e.status, e.offerExpiresAt ?? null, e.bookingReference ?? null, e.createdAt);
      } catch (err) {
        // The partial UNIQUE index is the real guard: two joins at the same moment cannot both win.
        if (/UNIQUE constraint failed: waitlist_entries/.test(err.message)) throw new DomainError('ALREADY_ON_WAITLIST', 'You are already on the waitlist for this tier');
        throw err;
      }
      return waitlistFromRow(sql.getWaitlistEntry.get(e.id));
    },
    async getWaitlistEntry(id) { return waitlistFromRow(sql.getWaitlistEntry.get(id)); },
    async listWaitingEntries(tierId) { return sql.listWaitingEntries.all(tierId).map(waitlistFromRow); },
    async listWaitlistByUser(userId) { return sql.listWaitlistByUser.all(userId).map(waitlistFromRow); },
    async listExpiredOffers(nowIso) { return sql.listExpiredOffers.all(nowIso).map(waitlistFromRow); },
    // Change an entry's status ONLY IF it still has the status we expect (true = we made the change).
    async transitionWaitlistEntry(id, from, to, { offerExpiresAt = null, bookingReference = null } = {}) {
      return sql.transitionWaitlistEntry.run(to, offerExpiresAt, bookingReference, id, from).changes === 1;
    },

    close() { db.close(); },
  };
}
