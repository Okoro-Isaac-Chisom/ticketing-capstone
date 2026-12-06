// The Build 6 MOCK of the API. The pages no longer use it (they use api.js, which talks to the
// real server), but it stays as a fake backend for tests and as a reference for the response
// shapes. A test checks that these shapes still match the real server.
import { createMockData } from './mockData.js';

// Same shape as the server's errors: { error: { code, message } } becomes ApiError(code, message).
export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export const HOLD_SECONDS = 600; // how long unpaid seats are held (the real server adds this in Build 8)
const MAX_TICKETS = 10;

// ---------- mock state (replaced by the real server later) ----------
let data = createMockData();
let delayMs = 150;            // pretend the network takes a moment
let clock = () => Date.now(); // tests can replace the clock

// Test helper: start again from fresh data, optionally with no delay and a fake clock.
export function resetMock({ delay = 150, now = () => Date.now() } = {}) {
  data = createMockData();
  delayMs = delay;
  clock = now;
}

const pause = () => new Promise((resolve) => setTimeout(resolve, delayMs));
const seatsLeft = (tier) => tier.capacity - tier.sold;

function toSummary(event) {
  return {
    id: event.id, title: event.title, city: event.city, venue: event.venue, startsAt: event.startsAt,
    status: event.status,
    cheapestPriceCents: event.tiers.length ? Math.min(...event.tiers.map((t) => t.priceCents)) : null,
    seatsLeft: event.tiers.reduce((sum, t) => sum + seatsLeft(t), 0),
  };
}

// "2027-03-20" -> start of that day; with end = true -> the last millisecond of that day (UTC).
function dateMs(text, end = false) {
  if (!/^\d{4}-\d{2}-\d{2}(T.*)?$/.test(text) || Number.isNaN(Date.parse(text))) {
    throw new ApiError(400, 'VALIDATION', 'Dates must look like 2027-03-20.');
  }
  const ms = Date.parse(text);
  return end && text.length === 10 ? ms + 86_400_000 - 1 : ms;
}

// Release the seats of unpaid bookings whose hold has run out.
function releaseExpired() {
  for (const booking of data.bookings.values()) {
    if (booking.status === 'pending' && clock() > Date.parse(booking.expiresAt)) cancelInternal(booking);
  }
}

function cancelInternal(booking) {
  const event = data.events.find((e) => e.id === booking.eventId);
  const tier = event.tiers.find((t) => t.id === booking.tierId);
  tier.sold -= booking.quantity; // seats go back exactly once (only pending bookings get here)
  booking.status = 'cancelled';
}

// ---------- the functions the pages call ----------

// GET /api/events  ->  { events: [summary, ...] }
export async function listEvents({ q, city, from, to, maxPriceCents, onlyAvailable, sort = 'date' } = {}) {
  await pause();
  releaseExpired();
  if (maxPriceCents !== undefined && (!Number.isInteger(maxPriceCents) || maxPriceCents < 0)) {
    throw new ApiError(400, 'VALIDATION', 'maxPriceCents must be a whole number of cents.');
  }
  if (!['date', 'price', 'availability'].includes(sort)) {
    throw new ApiError(400, 'VALIDATION', 'sort must be date, price or availability.');
  }
  const fromMs = from ? dateMs(from) : undefined;
  const toMs = to ? dateMs(to, true) : undefined;
  if (fromMs !== undefined && toMs !== undefined && fromMs > toMs) {
    throw new ApiError(400, 'VALIDATION', 'The start date must not be after the end date.');
  }
  const needle = (q ?? '').trim().toLowerCase();
  const wantedCity = (city ?? '').trim().toLowerCase();

  const events = data.events.map(toSummary).filter((e) => {
    if (needle && !`${e.title} ${e.venue}`.toLowerCase().includes(needle)) return false;
    if (wantedCity && e.city.toLowerCase() !== wantedCity) return false;
    const start = Date.parse(e.startsAt);
    if (fromMs !== undefined && start < fromMs) return false;
    if (toMs !== undefined && start > toMs) return false;
    if (maxPriceCents !== undefined && (e.cheapestPriceCents === null || e.cheapestPriceCents > maxPriceCents)) return false;
    if (onlyAvailable && e.seatsLeft <= 0) return false;
    return true;
  });

  const byDate = (a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt);
  const byPrice = (a, b) => (a.cheapestPriceCents ?? Infinity) - (b.cheapestPriceCents ?? Infinity);
  const primary = { date: byDate, price: byPrice, availability: (a, b) => b.seatsLeft - a.seatsLeft }[sort];
  // Ties are broken by title, then id, so the order is always predictable (same as the server).
  events.sort((a, b) => primary(a, b) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  return { events };
}

// GET /api/events/:id  ->  { event, tiers: [{ ...tier, seatsLeft }] }
export async function getEvent(eventId) {
  await pause();
  releaseExpired();
  const event = data.events.find((e) => e.id === eventId);
  if (!event) throw new ApiError(404, 'NOT_FOUND', `Event ${eventId} not found`);
  const { tiers, ...rest } = event;
  return {
    event: { ...rest, organizerId: 'mock-organizer', createdAt: '2026-01-01T00:00:00.000Z' },
    tiers: tiers.map((t) => ({ id: t.id, eventId: event.id, name: t.name, priceCents: t.priceCents, capacity: t.capacity, sold: t.sold, held: 0, seatsLeft: seatsLeft(t) })),
  };
}

// POST /api/bookings  ->  a pending booking (the mock also adds expiresAt for the countdown)
export async function createBooking({ eventId, tierId, quantity }) {
  await pause();
  releaseExpired();
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_TICKETS) {
    throw new ApiError(400, 'VALIDATION', `quantity must be a whole number from 1 to ${MAX_TICKETS}.`);
  }
  const event = data.events.find((e) => e.id === eventId);
  if (!event) throw new ApiError(404, 'NOT_FOUND', `Event ${eventId} not found`);
  const tier = event.tiers.find((t) => t.id === tierId);
  if (!tier) throw new ApiError(404, 'NOT_FOUND', `Tier ${tierId} not found`);
  if (quantity > seatsLeft(tier)) {
    throw new ApiError(409, 'SOLD_OUT', `Only ${seatsLeft(tier)} ticket(s) left in ${tier.name}`);
  }
  tier.sold += quantity;
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no look-alike characters
  let reference = '';
  do {
    reference = Array.from({ length: 6 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
  } while (data.bookings.has(reference));
  const booking = {
    id: `bk-${data.bookings.size + 1}`, reference, userId: 'mock-user', eventId, tierId, quantity,
    totalCents: tier.priceCents * quantity, // whole cents
    status: 'pending',
    refundCents: 0,
    createdAt: new Date(clock()).toISOString(),
    expiresAt: new Date(clock() + HOLD_SECONDS * 1000).toISOString(),
  };
  data.bookings.set(reference, booking);
  return { ...booking };
}

// POST /api/bookings/:reference/pay  ->  the paid booking, or PAYMENT_DECLINED
// mockCard is "success" or "declined". It is NEVER a real card number.
export async function pay({ reference, mockCard = 'success' }) {
  await pause();
  releaseExpired();
  if (mockCard !== 'success' && mockCard !== 'declined') {
    throw new ApiError(400, 'VALIDATION', 'mockCard must be "success" or "declined".');
  }
  const booking = data.bookings.get(reference);
  if (!booking) throw new ApiError(404, 'NOT_FOUND', `Booking ${reference} not found`);
  if (booking.status !== 'pending') {
    throw new ApiError(409, 'INVALID_TRANSITION', `A booking cannot move from "${booking.status}" to "paid"`);
  }
  if (mockCard === 'declined') throw new ApiError(402, 'PAYMENT_DECLINED', 'The mock card was declined');
  booking.status = 'paid';
  booking.chargeId = `ch_mock_${booking.id}`;
  return { ...booking, ticketCode: `TK1.mock.${booking.reference}` }; // the real server sends a signed code
}

// POST /api/bookings/:reference/cancel  ->  the cancelled booking (seats are released)
export async function cancelBooking(reference) {
  await pause();
  const booking = data.bookings.get(reference);
  if (!booking) throw new ApiError(404, 'NOT_FOUND', `Booking ${reference} not found`);
  if (booking.status === 'cancelled') throw new ApiError(409, 'ALREADY_CANCELLED', 'Booking is already cancelled');
  if (booking.status !== 'pending') throw new ApiError(409, 'INVALID_STATE', 'Paid bookings are refunded in a later build');
  cancelInternal(booking);
  return { ...booking };
}
