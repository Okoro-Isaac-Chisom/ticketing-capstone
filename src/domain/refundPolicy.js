import { DomainError } from "./errors.js";

const DAY_MS =
  24 *
  60 *
  60 *
  1000;

// All the numbers live here, so changing the policy is a one-line edit.
export const REFUND_POLICY =
  Object.freeze(
    {
      fullRefundDays: 7, // this many days or more before the event: 100% back
      halfRefundDays: 2, // from here up to the full window: 50% back
      halfPercent: 50, // below halfRefundDays: nothing back
    },
  );

// How much money goes back for a paid booking? Whole cents only, integer math.
// A half refund of an odd number of cents rounds DOWN (1001 cents -> 500).
export function calculateRefund({
  totalCents,
  eventStartsAt,
  now,
}) {
  if (
    !Number.isInteger(
      totalCents,
    ) ||
    totalCents <
      0
  ) {
    throw new DomainError(
      "VALIDATION",
      "totalCents must be whole cents, zero or more",
    );
  }
  const start =
    Date.parse(
      eventStartsAt,
    );
  if (
    Number.isNaN(
      start,
    )
  )
    throw new DomainError(
      "VALIDATION",
      "eventStartsAt is not a valid date",
    );
  if (
    !(
      now instanceof
      Date
    ) ||
    Number.isNaN(
      now.getTime(),
    )
  ) {
    throw new DomainError(
      "VALIDATION",
      "now must be a valid Date",
    );
  }

  const msLeft =
    start -
    now.getTime();
  let percent = 0;
  if (
    msLeft >=
    REFUND_POLICY.fullRefundDays *
      DAY_MS
  )
    percent = 100;
  else if (
    msLeft >=
    REFUND_POLICY.halfRefundDays *
      DAY_MS
  )
    percent =
      REFUND_POLICY.halfPercent;

  return {
    percent,
    refundCents:
      Math.floor(
        (totalCents *
          percent) /
          100,
      ),
  };
}
