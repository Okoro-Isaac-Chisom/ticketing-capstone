// How long an unpaid booking holds its seats. One place to change it.
export const HOLD_MINUTES = 15;

const MINUTE_MS =
  60 *
  1000;

// `now` is a Date. Returns the ISO time when the hold runs out.
export function holdExpiry(
  now,
) {
  return new Date(
    now.getTime() +
      HOLD_MINUTES *
        MINUTE_MS,
  ).toISOString();
}
