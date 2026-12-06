# Refunds, expiry and the waitlist (Build 8)

## The refund policy

How much money goes back depends on how long before the start the booking is cancelled
(`src/domain/refundPolicy.js`, a pure function):

| Time before the event starts | Refund |
|---|---|
| 7 days or more | 100% |
| 2 days or more (but under 7) | 50% |
| Under 2 days | 0% (the seats are still released) |
| The event has started | Not allowed (`EVENT_STARTED`) |

An **exact** boundary belongs to the better tier: exactly 7 days is 100%, exactly 2 days is 50%.
The refund is `Math.floor(amount × percent / 100)` in whole cents, so it is never more than the rule says.

A paid booking with a refund becomes `refunded`; with 0% it becomes `cancelled`. An unpaid booking just becomes `cancelled`.

## Doing things exactly once: compare-and-set

Two people clicking "cancel" at the same moment must not refund twice or release the seats twice. The trick:

```
move the booking from "paid" to "refunded", but ONLY IF it is still "paid"
```

The database makes that one step (`UPDATE ... WHERE status = 'paid'`). Exactly one request is told "you changed it".
**Only that winner** refunds the money and releases the seats. The loser gets `ALREADY_CANCELLED`.
If the gateway refund then fails, the winner undoes its claim, so the booking stays paid and nothing is half-done.

## Unpaid bookings expire (S10)

Every new booking has `expiresAt` (10 minutes by default, `HOLD_SECONDS`). After that:

- the **maintenance job** (every 30 seconds) cancels it and releases its seats once, or
- if the person tries to pay first, `pay` closes it on the spot and answers `BOOKING_EXPIRED`.

Both use the same compare-and-set, so the seats are released once whichever happens first.
If a payment is charged just as the hold expires, the money is refunded automatically.

## The waitlist (S11, S12)

A person can join a tier's waitlist only when it cannot give them their seats (`NOT_SOLD_OUT` otherwise),
and only once per tier (`ALREADY_ON_WAITLIST`, enforced by a unique index so two clicks cannot both win).

```mermaid
stateDiagram-v2
  [*] --> waiting: join
  waiting --> offered: seats free up and you are first
  waiting --> left: leave
  offered --> accepted: accept in time
  offered --> expired: time runs out
  offered --> left: no thanks
  accepted --> [*]: a pending booking is created
```

**An offer really holds the seats.** Each tier counts `sold` (booked) and `held` (reserved for offers).
Seats a customer can book = `capacity - sold - held`. Offering seats raises `held`; accepting turns held seats into sold
seats in one step; an expired offer lowers `held` and offers the same seats to the next person.
The database enforces `sold + held <= capacity`.

**Strict order.** If the first person wants 2 seats and only 1 is free, nobody is offered yet: we wait rather than
let someone behind them jump the queue.

**Accepting an offer** creates a normal pending booking (with its own 10-minute payment hold). It still has to be paid.

## Why time is a parameter

Code asks a **clock** (`src/lib/clock.js`) for the time instead of calling `Date.now()`. Tests use a fake clock and jump
exactly 1 millisecond before or after a boundary, with no waiting.

## Known gaps

- If the server crashed between "claim the cancellation" and "send the refund", the booking would say refunded without the money moving.
  A real system records the refund as a job to retry.
- Strict order can leave a seat unused while the first person (who wants more seats) waits.
- The job runs in the server process; two servers would both run it (the compare-and-set keeps that safe, just wasteful).
