import { test } from "node:test";
import assert from "node:assert/strict";

import { createMemoryRepository } from "../src/repositories/memory.js";
import { createSqliteRepository } from "../src/repositories/sqlite.js";
import { openDatabase } from "../src/db/connection.js";

import { createBookingService } from "../src/services/bookingService.js";
import { createTicketService } from "../src/services/ticketService.js";

import { createMockPaymentGateway } from "../src/lib/mockPaymentGateway.js";
import { createFakeClock } from "../src/lib/clock.js";

import { signTicket } from "../src/lib/ticketToken.js";

const BOOKED_AT =
  "2026-12-01T09:00:00.000Z";
const EVENT_START =
  "2026-12-20T17:00:00.000Z";

const TOKEN_SECRET =
  "build-nine-ticket-secret-for-tests-2026";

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

  const bookingService =
    createBookingService(
      {
        repo,
        gateway:
          createMockPaymentGateway(),
        now: () =>
          clock
            .now()
            .getTime(),
      },
    );

  const ticketService =
    createTicketService(
      {
        repo,
        tokenSecret:
          TOKEN_SECRET,
        now: () =>
          clock
            .now()
            .getTime(),
      },
    );

  return {
    repo,
    clock,
    bookingService,
    ticketService,
  };
}

async function createPaidBooking(
  ctx,
  quantity = 1,
) {
  const booking =
    await ctx.bookingService.book(
      "u1",
      {
        eventId:
          "e1",
        tierId:
          "t1",
        quantity,
      },
    );

  await ctx.bookingService.pay(
    "u1",
    booking.reference,
  );

  return booking;
}

for (const [
  name,
  make,
] of repositories) {
  test(`${name}: an attendee can retrieve QR tickets for a paid booking`, async () => {
    const ctx =
      await setup(
        make,
      );

    const booking =
      await createPaidBooking(
        ctx,
        2,
      );

    const tickets =
      await ctx.ticketService.getTickets(
        "u1",
        booking.reference,
      );

    assert.equal(
      tickets.length,
      2,
    );

    assert.ok(
      tickets.every(
        (
          ticket,
        ) =>
          ticket.bookingReference ===
          booking.reference,
      ),
    );

    assert.ok(
      tickets.every(
        (
          ticket,
        ) =>
          ticket.eventTitle ===
          "Show",
      ),
    );

    assert.ok(
      tickets.every(
        (
          ticket,
        ) =>
          ticket.status ===
          "valid",
      ),
    );

    assert.ok(
      tickets.every(
        (
          ticket,
        ) =>
          typeof ticket.qrCode ===
            "string" &&
          ticket.qrCode.startsWith(
            "data:image/png;base64,",
          ),
      ),
    );
  });

  test(`${name}: an attendee cannot retrieve another attendee's tickets`, async () => {
    const ctx =
      await setup(
        make,
      );

    const booking =
      await createPaidBooking(
        ctx,
      );

    await assert.rejects(
      ctx.ticketService.getTickets(
        "another-user",
        booking.reference,
      ),
      {
        code: "FORBIDDEN",
      },
    );
  });

  test(`${name}: tickets cannot be retrieved for an unpaid booking`, async () => {
    const ctx =
      await setup(
        make,
      );

    const booking =
      await ctx.bookingService.book(
        "u1",
        {
          eventId:
            "e1",
          tierId:
            "t1",
          quantity: 1,
        },
      );

    await assert.rejects(
      ctx.ticketService.getTickets(
        "u1",
        booking.reference,
      ),
      {
        code: "INVALID_STATE",
      },
    );
  });

  test(`${name}: a valid signed ticket can be checked in once`, async () => {
    const ctx =
      await setup(
        make,
      );

    const booking =
      await createPaidBooking(
        ctx,
      );

    const tickets =
      await ctx.repo.listTicketsByBooking(
        booking.reference,
      );

    const ticket =
      tickets[0];

    const token =
      signTicket(
        {
          ticketId:
            ticket.id,
          bookingReference:
            booking.reference,
        },
        {
          secret:
            TOKEN_SECRET,
        },
      );

    const result =
      await ctx.ticketService.checkIn(
        token,
      );

    assert.equal(
      result.success,
      true,
    );
    assert.equal(
      result.message,
      "Ticket checked in successfully",
    );
    assert.equal(
      result.ticketId,
      ticket.id,
    );
    assert.equal(
      result.bookingReference,
      booking.reference,
    );
    assert.equal(
      result.eventTitle,
      "Show",
    );
    assert.equal(
      result.checkedInAt,
      BOOKED_AT,
    );

    const savedTicket =
      await ctx.repo.getTicketById(
        ticket.id,
      );

    assert.equal(
      savedTicket.status,
      "checked_in",
    );
    assert.equal(
      savedTicket.checkedInAt,
      BOOKED_AT,
    );
  });

  test(`${name}: a forged ticket is rejected`, async () => {
    const ctx =
      await setup(
        make,
      );

    const booking =
      await createPaidBooking(
        ctx,
      );

    const tickets =
      await ctx.repo.listTicketsByBooking(
        booking.reference,
      );

    const ticket =
      tickets[0];

    const validToken =
      signTicket(
        {
          ticketId:
            ticket.id,
          bookingReference:
            booking.reference,
        },
        {
          secret:
            TOKEN_SECRET,
        },
      );

    const forgedToken = `${validToken}changed`;

    await assert.rejects(
      ctx.ticketService.checkIn(
        forgedToken,
      ),
      {
        code: "INVALID_TICKET",
      },
    );

    const savedTicket =
      await ctx.repo.getTicketById(
        ticket.id,
      );

    assert.equal(
      savedTicket.status,
      "valid",
    );
  });

  test(`${name}: a ticket cannot be checked in twice`, async () => {
    const ctx =
      await setup(
        make,
      );

    const booking =
      await createPaidBooking(
        ctx,
      );

    const tickets =
      await ctx.repo.listTicketsByBooking(
        booking.reference,
      );

    const ticket =
      tickets[0];

    const token =
      signTicket(
        {
          ticketId:
            ticket.id,
          bookingReference:
            booking.reference,
        },
        {
          secret:
            TOKEN_SECRET,
        },
      );

    await ctx.ticketService.checkIn(
      token,
    );

    await assert.rejects(
      ctx.ticketService.checkIn(
        token,
      ),
      {
        code: "ALREADY_CHECKED_IN",
      },
    );

    const savedTicket =
      await ctx.repo.getTicketById(
        ticket.id,
      );

    assert.equal(
      savedTicket.status,
      "checked_in",
    );
  });

  test(`${name}: a refunded booking cannot use its old ticket`, async () => {
    const ctx =
      await setup(
        make,
      );

    const booking =
      await createPaidBooking(
        ctx,
      );

    const tickets =
      await ctx.repo.listTicketsByBooking(
        booking.reference,
      );

    const ticket =
      tickets[0];

    const token =
      signTicket(
        {
          ticketId:
            ticket.id,
          bookingReference:
            booking.reference,
        },
        {
          secret:
            TOKEN_SECRET,
        },
      );

    await ctx.bookingService.cancel(
      "u1",
      booking.reference,
    );

    await assert.rejects(
      ctx.ticketService.checkIn(
        token,
      ),
      {
        code: "INVALID_TICKET",
      },
    );

    await assert.rejects(
      ctx.ticketService.getTickets(
        "u1",
        booking.reference,
      ),
      {
        code: "INVALID_STATE",
      },
    );
  });
}
