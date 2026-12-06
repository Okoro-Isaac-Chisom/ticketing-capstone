// The ONLY file the pages use to get data. Pages never call fetch themselves.
// It talks to the real server (see docs/api-examples.md) and returns the same shapes
// the Build 6 mock did, so the pages did not need to change much.
import { getSession, saveSession, clearSession } from './session.js';

// Every server error looks like { error: { code, message } }; here it becomes an ApiError.
export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    if (details !== undefined) this.details = details; // extra facts, for example when a ticket was first used
  }
}

let fetchFn = (...args) => globalThis.fetch(...args); // tests can replace this
export function useFetch(fn) { fetchFn = fn; }

// One function does every request, so the token, JSON and error handling live in ONE place.
//   auth: true         -> a login is required (the call fails at once if there is none)
//   optionalAuth: true -> send the token if we have one (for pages that differ when logged in)
async function request(method, path, { body, auth = false, optionalAuth = false } = {}) {
  const session = getSession();
  if (auth && !session) throw new ApiError(401, 'UNAUTHENTICATED', 'Log in to continue.');

  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (session && (auth || optionalAuth)) headers.Authorization = `Bearer ${session.token}`;

  let response;
  try {
    response = await fetchFn(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Could not reach the server. Check your connection and try again.');
  }

  let json = null;
  try { json = await response.json(); } catch { /* an empty or non-JSON body */ }

  if (!response.ok) {
    const problem = json?.error;
    // The server says the token is no good (expired, edited...): forget it, so the next page asks for a login.
    if (response.status === 401 && problem?.code === 'UNAUTHENTICATED') clearSession();
    throw new ApiError(response.status, problem?.code ?? 'UNKNOWN', problem?.message ?? 'Something went wrong. Please try again.', problem?.details);
  }
  return json;
}

// ---------- accounts ----------
export async function signup({ name, email, password, role }) {
  const result = await request('POST', '/api/auth/signup', { body: { name, email, password, role } });
  saveSession(result);
  return result.user;
}

export async function login({ email, password }) {
  const result = await request('POST', '/api/auth/login', { body: { email, password } });
  saveSession(result);
  return result.user;
}

export function logout() {
  clearSession(); // tokens are stateless: forgetting it here is the whole logout
}

// ---------- events (public) ----------
export function listEvents({ q, city, from, to, maxPriceCents, onlyAvailable, sort } = {}) {
  const params = new URLSearchParams();
  const add = (key, value) => { if (value !== undefined && value !== null && value !== '') params.set(key, String(value)); };
  add('q', q); add('city', city); add('from', from); add('to', to);
  add('maxPriceCents', maxPriceCents); add('onlyAvailable', onlyAvailable); add('sort', sort);
  const query = params.toString();
  return request('GET', `/api/events${query ? `?${query}` : ''}`);
}

export function getEvent(eventId) {
  return request('GET', `/api/events/${encodeURIComponent(eventId)}`, { optionalAuth: true });
}

// ---------- bookings (attendees) ----------
export function createBooking({ eventId, tierId, quantity }) {
  return request('POST', '/api/bookings', { auth: true, body: { eventId, tierId, quantity } });
}

// mockCard is "success" or "declined". It is NEVER a real card number.
export function pay({ reference, mockCard }) {
  return request('POST', `/api/bookings/${encodeURIComponent(reference)}/pay`, { auth: true, body: { mockCard } });
}

export function cancelBooking(reference) {
  return request('POST', `/api/bookings/${encodeURIComponent(reference)}/cancel`, { auth: true });
}

export function listMyBookings() {
  return request('GET', '/api/bookings', { auth: true });
}

export function getBooking(reference) {
  return request('GET', `/api/bookings/${encodeURIComponent(reference)}`, { auth: true });
}

// How much money would come back if this booking were cancelled right now? { refundCents, percent, ... }
export function previewCancel(reference) {
  return request('GET', `/api/bookings/${encodeURIComponent(reference)}/cancel-preview`, { auth: true });
}

// ---------- waitlist (attendees) ----------
export function joinWaitlist({ tierId, quantity }) {
  return request('POST', '/api/waitlist', { auth: true, body: { tierId, quantity } });
}

export function listMyWaitlist() {
  return request('GET', '/api/waitlist', { auth: true });
}

// Accepting an offer returns a pending booking that still has to be paid.
export function acceptOffer(entryId) {
  return request('POST', `/api/waitlist/${encodeURIComponent(entryId)}/accept`, { auth: true });
}

export function leaveWaitlist(entryId) {
  return request('POST', `/api/waitlist/${encodeURIComponent(entryId)}/leave`, { auth: true });
}

// ---------- events (organizers) ----------
export function createEvent({ title, city, venue, startsAt }) {
  return request('POST', '/api/events', { auth: true, body: { title, city, venue, startsAt } });
}

export function addTier(eventId, { name, priceCents, capacity }) {
  return request('POST', `/api/events/${encodeURIComponent(eventId)}/tiers`, { auth: true, body: { name, priceCents, capacity } });
}

export function publishEvent(eventId) {
  return request('POST', `/api/events/${encodeURIComponent(eventId)}/publish`, { auth: true });
}

export function unpublishEvent(eventId) {
  return request('POST', `/api/events/${encodeURIComponent(eventId)}/unpublish`, { auth: true });
}

export function listMyEvents() {
  return request('GET', '/api/my/events', { auth: true });
}

// ---------- door staff and check-in ----------
export function assignStaff(eventId, email) {
  return request('POST', `/api/events/${encodeURIComponent(eventId)}/staff`, { auth: true, body: { email } });
}

export function listEventStaff(eventId) {
  return request('GET', `/api/events/${encodeURIComponent(eventId)}/staff`, { auth: true });
}

export function listStaffEvents() {
  return request('GET', '/api/staff/events', { auth: true });
}

// Check one ticket in. The server decides everything (the browser only passes the code along).
export function checkin({ eventId, code }) {
  return request('POST', '/api/checkin', { auth: true, body: { eventId, code } });
}
