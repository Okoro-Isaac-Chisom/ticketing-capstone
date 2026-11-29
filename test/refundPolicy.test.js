import { test } from "node:test";
import assert from "node:assert/strict";
import { calculateRefund } from "../src/domain/refundPolicy.js";
import { createFakeClock } from "../src/lib/clock.js";

const DAY =
  24 *
  60 *
  60 *
  1000;
const START =
  "2026-12-20T17:00:00Z";
const startMs =
  Date.parse(
    START,
  );
const at =
  (
    msBeforeStart,
  ) =>
    new Date(
      startMs -
        msBeforeStart,
    );
const refund =
  (
    totalCents,
    msBeforeStart,
  ) =>
    calculateRefund(
      {
        totalCents,
        eventStartsAt:
          START,
        now: at(
          msBeforeStart,
        ),
      },
    );

test("10 days before the event: full refund", () => {
  assert.deepEqual(
    refund(
      5000,
      10 *
        DAY,
    ),
    {
      percent: 100,
      refundCents: 5000,
    },
  );
});

test("boundary: exactly 7 days before is still a full refund", () => {
  assert.equal(
    refund(
      5000,
      7 *
        DAY,
    )
      .percent,
    100,
  );
});

test("boundary: 1 millisecond inside the 7-day line is a half refund", () => {
  assert.deepEqual(
    refund(
      5000,
      7 *
        DAY -
        1,
    ),
    {
      percent: 50,
      refundCents: 2500,
    },
  );
});

test("boundary: exactly 2 days before is still a half refund", () => {
  assert.equal(
    refund(
      5000,
      2 *
        DAY,
    )
      .percent,
    50,
  );
});

test("boundary: 1 millisecond inside the 2-day line is no refund", () => {
  assert.deepEqual(
    refund(
      5000,
      2 *
        DAY -
        1,
    ),
    {
      percent: 0,
      refundCents: 0,
    },
  );
});

test("after the event has started: no refund", () => {
  assert.equal(
    refund(
      5000,
      -1000,
    )
      .refundCents,
    0,
  );
});

test("an odd number of cents rounds down on a half refund", () => {
  assert.equal(
    refund(
      1001,
      3 *
        DAY,
    )
      .refundCents,
    500,
  );
});

test("a free ticket refunds nothing and does not crash", () => {
  assert.deepEqual(
    refund(
      0,
      10 *
        DAY,
    ),
    {
      percent: 100,
      refundCents: 0,
    },
  );
});

test("bad input is a VALIDATION error", () => {
  const ok =
    {
      totalCents: 100,
      eventStartsAt:
        START,
      now: new Date(
        startMs -
          10 *
            DAY,
      ),
    };
  for (const bad of [
    {
      totalCents: 10.5,
    },
    {
      totalCents:
        -1,
    },
    {
      totalCents:
        "100",
    },
    {
      eventStartsAt:
        "not a date",
    },
    {
      now: "yesterday",
    },
  ]) {
    assert.throws(
      () =>
        calculateRefund(
          {
            ...ok,
            ...bad,
          },
        ),
      {
        code: "VALIDATION",
      },
    );
  }
});

test("a fake clock moves only when told to, and the refund drops as time passes", () => {
  const clock =
    createFakeClock(
      "2026-12-01T00:00:00Z",
    );
  const ask =
    () =>
      calculateRefund(
        {
          totalCents: 4000,
          eventStartsAt:
            START,
          now: clock.now(),
        },
      );
  assert.equal(
    ask()
      .percent,
    100,
  );
  clock.advance(
    13 *
      DAY +
      1000,
  ); // now just under 7 days before the event
  assert.equal(
    ask()
      .percent,
    50,
  );
  clock.advance(
    5 *
      DAY,
  ); // now under 2 days before
  assert.equal(
    ask()
      .percent,
    0,
  );
});
