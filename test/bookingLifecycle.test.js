import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryRepository } from "../src/repositories/memory.js";
import { createSqliteRepository } from "../src/repositories/sqlite.js";
import { openDatabase } from "../src/db/connection.js";
import { createBookingService } from "../src/services/bookingService.js";
import { createMockPaymentGateway } from "../src/lib/mockPaymentGateway.js";
import { createFakeClock } from "../src/lib/clock.js";

const MIN =
  60 *
  1000;
const DAY =
  24 *
  60 *
  MIN;
const EVENT_START =
  "2026-12-20T17:00:00.000Z";
const BOOKED_AT =
  "2026-12-01T09:00:00.000Z"; // 19 days before the event

// The same checks run against BOTH repositories.
const repositories =
  [
    [
      "memory",
      () =>
        createMemoryRepository(),
    ],
    [
      "sqlite",
      () =>
        createSqliteRepository(
          openDatabase(
            ":memory:",
          ),
        ),
    ],
  ];

async function setup(
  makeRepo,
) {
  const repo =
    makeRepo();
  await repo.insertEvent(
    {
      id: "e1",
      organizerId:
        "org1",
      title:
        "Show",
      city: "Lagos",
      venue:
        "Hall",
      startsAt:
        EVENT_START,
      status:
        "PUBLISHED",
      createdAt:
        BOOKED_AT,
    },
  );
  await repo.insertTier(
    {
      id: "t1",
      eventId:
        "e1",
      name: "General",
      priceCents: 5000,
      capacity: 10,
      sold: 0,
    },
  );

  const clock =
    createFakeClock(
      BOOKED_AT,
    );
  const real =
    createMockPaymentGateway();
  const charges =
    [];
  const refunds =
    [];
  // A plain object: tests can swap charge/refund later and the service sees the change.
  const gateway =
    {
      charge:
        async (
          args,
        ) => {
          charges.push(
            args,
          );
          return real.charge(
            args,
          );
        },
      refund:
        async (
          args,
        ) => {
          refunds.push(
            args,
          );
          return real.refund(
            args,
          );
        },
    };
  const service =
    createBookingService(
      {
        repo,
        gateway,
        now: () =>
          clock
            .now()
            .getTime(),
      },
    );
  return {
    repo,
    clock,
    service,
    gateway,
    real,
    charges,
    refunds,
  };
}

const book =
  (
    ctx,
    userId = "u1",
    quantity = 1,
  ) =>
    ctx.service.book(
      userId,
      {
        eventId:
          "e1",
        tierId:
          "t1",
        quantity,
      },
    );
const sold =
  async (
    ctx,
  ) =>
    (
      await ctx.repo.getTier(
        "t1",
      )
    )
      .sold;

for (const [
  name,
  make,
] of repositories) {
  test(`${name}: a new booking is held for 15 minutes`, async () => {
    const ctx =
      await setup(
        make,
      );
    const b =
      await book(
        ctx,
      );
    assert.equal(
      b.status,
      "pending",
    );
    assert.equal(
      b.createdAt,
      BOOKED_AT,
    );
    assert.equal(
      b.expiresAt,
      "2026-12-01T09:15:00.000Z",
    );
  });

  test(`${name}: boundary: 1 ms before the deadline the seats are held, exactly on it they are released once`, async () => {
    const ctx =
      await setup(
        make,
      );
    await book(
      ctx,
      "u1",
      2,
    );
    const other =
      await book(
        ctx,
        "u2",
        1,
      );
    await ctx.service.pay(
      "u2",
      other.reference,
    ); // u2 paid, so u2 keeps its seat

    ctx.clock.advance(
      15 *
        MIN -
        1,
    );
    assert.equal(
      await ctx.service.expireOverdue(),
      0,
    );
    assert.equal(
      await sold(
        ctx,
      ),
      3,
    );

    ctx.clock.advance(
      1,
    );
    assert.equal(
      await ctx.service.expireOverdue(),
      1,
    );
    assert.equal(
      await sold(
        ctx,
      ),
      1,
    );

    // Running it again must not release the same seats a second time.
    assert.equal(
      await ctx.service.expireOverdue(),
      0,
    );
    assert.equal(
      await sold(
        ctx,
      ),
      1,
    );
  });

  test(`${name}: seats held by an expired booking can be bought by someone else`, async () => {
    const ctx =
      await setup(
        make,
      );
    await book(
      ctx,
      "u1",
      10,
    ); // the whole tier
    await assert.rejects(
      book(
        ctx,
        "u2",
        1,
      ),
      {
        code: "SOLD_OUT",
      },
    );
    ctx.clock.advance(
      15 *
        MIN,
    );
    const second =
      await book(
        ctx,
        "u2",
        1,
      );
    assert.equal(
      second.status,
      "pending",
    );
    assert.equal(
      await sold(
        ctx,
      ),
      1,
    );
  });

  test(`${name}: paying after the deadline is refused, releases the seats and never charges`, async () => {
    const ctx =
      await setup(
        make,
      );
    const b =
      await book(
        ctx,
        "u1",
        2,
      );
    ctx.clock.advance(
      15 *
        MIN,
    );
    await assert.rejects(
      ctx.service.pay(
        "u1",
        b.reference,
      ),
      {
        code: "INVALID_STATE",
      },
    );
    assert.equal(
      (
        await ctx.repo.getBookingByReference(
          b.reference,
        )
      )
        .status,
      "cancelled",
    );
    assert.equal(
      await sold(
        ctx,
      ),
      0,
    );
    assert.equal(
      ctx
        .charges
        .length,
      0,
    );
    await assert.rejects(
      ctx.service.pay(
        "u1",
        b.reference,
      ),
      {
        code: "INVALID_TRANSITION",
      },
    );
    assert.equal(
      await sold(
        ctx,
      ),
      0,
    );
  });

  test(`${name}: a paid booking never expires`, async () => {
    const ctx =
      await setup(
        make,
      );
    const b =
      await book(
        ctx,
      );
    await ctx.service.pay(
      "u1",
      b.reference,
    );
    ctx.clock.advance(
      DAY,
    );
    assert.equal(
      await ctx.service.expireOverdue(),
      0,
    );
    assert.equal(
      (
        await ctx.service.getBooking(
          "u1",
          b.reference,
        )
      )
        .status,
      "paid",
    );
    assert.equal(
      await sold(
        ctx,
      ),
      1,
    );
  });

  test(`${name}: cancelling a paid booking 19 days ahead refunds everything`, async () => {
    const ctx =
      await setup(
        make,
      );
    const b =
      await book(
        ctx,
        "u1",
        2,
      ); // 10000 cents
    const paid =
      await ctx.service.pay(
        "u1",
        b.reference,
      );
    const done =
      await ctx.service.cancel(
        "u1",
        b.reference,
      );
    assert.equal(
      done.status,
      "refunded",
    );
    assert.equal(
      done.refundCents,
      10000,
    );
    assert.match(
      done.refundId,
      /^re_/,
    );
    assert.equal(
      ctx
        .refunds
        .length,
      1,
    );
    assert.equal(
      ctx
        .refunds[0]
        .chargeId,
      paid.chargeId,
    );
    assert.equal(
      ctx
        .refunds[0]
        .amountCents,
      10000,
    );
    assert.equal(
      await sold(
        ctx,
      ),
      0,
    );
  });

  test(`${name}: cancelling 3 days ahead refunds half`, async () => {
    const ctx =
      await setup(
        make,
      );
    const b =
      await book(
        ctx,
        "u1",
        1,
      ); // 5000 cents
    await ctx.service.pay(
      "u1",
      b.reference,
    );
    ctx.clock.set(
      "2026-12-17T12:00:00.000Z",
    );
    const done =
      await ctx.service.cancel(
        "u1",
        b.reference,
      );
    assert.equal(
      done.status,
      "refunded",
    );
    assert.equal(
      done.refundCents,
      2500,
    );
    assert.equal(
      await sold(
        ctx,
      ),
      0,
    );
  });

  test(`${name}: cancelling less than 2 days ahead cancels with no money back`, async () => {
    const ctx =
      await setup(
        make,
      );
    const b =
      await book(
        ctx,
        "u1",
        1,
      );
    await ctx.service.pay(
      "u1",
      b.reference,
    );
    ctx.clock.set(
      "2026-12-19T12:00:00.000Z",
    );
    const done =
      await ctx.service.cancel(
        "u1",
        b.reference,
      );
    assert.equal(
      done.status,
      "cancelled",
    );
    assert.equal(
      "refundCents" in
        done,
      false,
    );
    assert.equal(
      ctx
        .refunds
        .length,
      0,
    );
    assert.equal(
      await sold(
        ctx,
      ),
      0,
    );
  });

  test(`${name}: two simultaneous cancels of a paid booking refund once and release the seats once`, async () => {
    const ctx =
      await setup(
        make,
      );
    const b =
      await book(
        ctx,
        "u1",
        2,
      );
    await ctx.service.pay(
      "u1",
      b.reference,
    );
    const other =
      await book(
        ctx,
        "u2",
        1,
      );
    await ctx.service.pay(
      "u2",
      other.reference,
    ); // sold is now 3
    const results =
      await Promise.allSettled(
        [
          ctx.service.cancel(
            "u1",
            b.reference,
          ),
          ctx.service.cancel(
            "u1",
            b.reference,
          ),
        ],
      );
    assert.equal(
      results.filter(
        (
          r,
        ) =>
          r.status ===
          "fulfilled",
      )
        .length,
      1,
    );
    assert.equal(
      ctx
        .refunds
        .length,
      1,
    );
    assert.equal(
      await sold(
        ctx,
      ),
      1,
    ); // 3 - 2. Releasing twice would give 0 or less.
  });

  test(`${name}: if the provider cannot send the refund, the booking and seats stay as they were and a retry works`, async () => {
    const ctx =
      await setup(
        make,
      );
    const b =
      await book(
        ctx,
        "u1",
        1,
      );
    await ctx.service.pay(
      "u1",
      b.reference,
    );
    ctx.gateway.refund =
      async () => ({
        ok: false,
        reason:
          "provider down",
      });

    await assert.rejects(
      ctx.service.cancel(
        "u1",
        b.reference,
      ),
      {
        code: "REFUND_FAILED",
      },
    );
    const after =
      await ctx.repo.getBookingByReference(
        b.reference,
      );
    assert.equal(
      after.status,
      "paid",
    );
    assert.equal(
      "refundCents" in
        after,
      false,
    );
    assert.equal(
      await sold(
        ctx,
      ),
      1,
    );

    ctx.gateway.refund =
      (
        args,
      ) =>
        ctx.real.refund(
          args,
        ); // the provider is back
    const done =
      await ctx.service.cancel(
        "u1",
        b.reference,
      );
    assert.equal(
      done.status,
      "refunded",
    );
    assert.equal(
      await sold(
        ctx,
      ),
      0,
    );
  });

  test(`${name}: a paid booking cannot be cancelled once the event has started`, async () => {
    const ctx =
      await setup(
        make,
      );
    const b =
      await book(
        ctx,
        "u1",
        1,
      );
    await ctx.service.pay(
      "u1",
      b.reference,
    );
    ctx.clock.set(
      EVENT_START,
    ); // exactly the start time
    await assert.rejects(
      ctx.service.cancel(
        "u1",
        b.reference,
      ),
      {
        code: "INVALID_STATE",
      },
    );
    assert.equal(
      (
        await ctx.repo.getBookingByReference(
          b.reference,
        )
      )
        .status,
      "paid",
    );
    assert.equal(
      await sold(
        ctx,
      ),
      1,
    );
  });

  test(`${name}: if the hold runs out while the card is being charged, the charge is returned`, async () => {
    const ctx =
      await setup(
        make,
      );
    const b =
      await book(
        ctx,
        "u1",
        2,
      ); // 10000 cents
    const realCharge =
      ctx
        .gateway
        .charge;
    ctx.gateway.charge =
      async (
        args,
      ) => {
        ctx.clock.advance(
          20 *
            MIN,
        ); // the card is so slow that the hold runs out
        await ctx.service.expireOverdue(); // and the system releases the booking meanwhile
        return realCharge(
          args,
        );
      };
    await assert.rejects(
      ctx.service.pay(
        "u1",
        b.reference,
      ),
      {
        code: "INVALID_STATE",
      },
    );
    assert.equal(
      ctx
        .refunds
        .length,
      1,
    );
    assert.equal(
      ctx
        .refunds[0]
        .amountCents,
      10000,
    );
    assert.equal(
      (
        await ctx.repo.getBookingByReference(
          b.reference,
        )
      )
        .status,
      "cancelled",
    );
    assert.equal(
      await sold(
        ctx,
      ),
      0,
    );
  });

  test(`${name}: two pay requests at the same moment: one wins, the other charge is returned`, async () => {
    const ctx =
      await setup(
        make,
      );
    const b =
      await book(
        ctx,
        "u1",
        1,
      );
    const results =
      await Promise.allSettled(
        [
          ctx.service.pay(
            "u1",
            b.reference,
          ),
          ctx.service.pay(
            "u1",
            b.reference,
          ),
        ],
      );
    assert.equal(
      results.filter(
        (
          r,
        ) =>
          r.status ===
          "fulfilled",
      )
        .length,
      1,
    );
    assert.equal(
      ctx
        .refunds
        .length,
      1,
    );
    const final =
      await ctx.repo.getBookingByReference(
        b.reference,
      );
    assert.equal(
      final.status,
      "paid",
    );
    assert.notEqual(
      ctx
        .refunds[0]
        .chargeId,
      final.chargeId,
    ); // the loser's charge was returned, not the winner's
  });
}
