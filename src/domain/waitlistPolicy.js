// How long a waitlist offer lasts. One place to change it.
export const OFFER_MINUTES = 30;

const MINUTE_MS = 60 * 1000;

// `now` is a Date. Returns the ISO time when the offer runs out.
export function offerExpiry(now) {
  return new Date(now.getTime() + OFFER_MINUTES * MINUTE_MS).toISOString();
}
