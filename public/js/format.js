// Pure helper functions (no DOM, no network) so they are easy to test in Node.

export const MAX_TICKETS = 10; // same limit as the server

// Money is stored as WHOLE CENTS (kobo). This is the ONE place that turns it into text:
// 250000 -> "₦2,500", 50 -> "₦0.50", 0 -> "Free".
export function formatPrice(cents) {
  if (!Number.isInteger(cents) || cents < 0) {
    throw new TypeError('formatPrice needs a whole, non-negative number of cents');
  }
  if (cents === 0) return 'Free';
  const naira = Math.trunc(cents / 100); // integer maths: no floating-point rounding
  const kobo = cents % 100;
  const nairaText = naira.toLocaleString('en-US'); // 1,234,567
  return kobo === 0 ? `₦${nairaText}` : `₦${nairaText}.${String(kobo).padStart(2, '0')}`;
}

// "2027-03-20T17:00:00Z" -> "20 Mar 2027, 18:00" in Nigerian time (WAT, UTC+1).
export function formatDate(iso) {
  return new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos',
  }).format(new Date(iso));
}

// Checks the quantity a person typed. Returns { ok: true, quantity } or { ok: false, message }.
// Rules: a whole number, at least 1, at most 10, and no more than the seats left.
export function checkQuantity(raw, seatsLeft) {
  const text = String(raw ?? '').trim();
  if (text === '') return { ok: false, message: 'Enter how many tickets you want.' };
  const quantity = Number(text);
  if (!Number.isInteger(quantity)) return { ok: false, message: 'Enter a whole number of tickets.' };
  if (quantity < 1) return { ok: false, message: 'Choose at least 1 ticket.' };
  if (quantity > MAX_TICKETS) return { ok: false, message: `You can book at most ${MAX_TICKETS} tickets at a time.` };
  if (quantity > seatsLeft) return { ok: false, message: `Only ${seatsLeft} ticket${seatsLeft === 1 ? '' : 's'} left.` };
  return { ok: true, quantity };
}

// Whole seconds left until `expiresAtMs`, never below 0.
export function secondsLeft(expiresAtMs, nowMs) {
  return Math.max(0, Math.ceil((expiresAtMs - nowMs) / 1000));
}

// 605 -> "10:05"
export function formatCountdown(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
