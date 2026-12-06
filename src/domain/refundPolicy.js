import { DomainError } from './errors.js';
import { requireWholeNumber } from './validation.js';

// The refund policy: how much money goes back depends on how close the event is.
//   7 days or more before the start -> 100%
//   2 days or more (but under 7)    ->  50%
//   under 2 days                    ->   0%   (the seats are still released)
// An EXACT boundary belongs to the better tier: exactly 7 days is 100%, exactly 2 days is 50%.
// This is a PURE function: the same inputs always give the same answer, and it touches nothing.
const DAY_MS = 24 * 60 * 60 * 1000;

function toMs(value, field) {
  const ms = typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(ms)) throw new DomainError('VALIDATION', `${field} must be a valid time`);
  return ms;
}

export function calculateRefund({ amountCents, startsAt, now }) {
  requireWholeNumber(amountCents, 'amountCents', 0);
  const untilStart = toMs(startsAt, 'startsAt') - toMs(now, 'now');

  // At or after the start time the event has begun: nothing can be cancelled any more.
  if (untilStart <= 0) {
    throw new DomainError('EVENT_STARTED', 'The event has already started, so this booking can no longer be cancelled');
  }

  let percent = 0;
  if (untilStart >= 7 * DAY_MS) percent = 100;
  else if (untilStart >= 2 * DAY_MS) percent = 50;

  // Math.floor on whole cents: we never refund a fraction of a kobo, and never more than was paid.
  return { percent, refundCents: Math.floor((amountCents * percent) / 100) };
}
