import {
  describe,
  test,
  before,
  after,
} from "node:test";

import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { createApp } from "../src/http/app.js";
import { createMemoryRepository } from "../src/repositories/memory.js";
import { createBookingService } from "../src/services/bookingService.js";
import { createMockPaymentGateway } from "../src/lib/mockPaymentGateway.js";
import { signTicket } from "../src/lib/ticketToken.js";

import {
  makeUser,
  TEST_SECRET,
} from "./helpers.js";

const PUBLIC_DIR =
  fileURLToPath(
    new URL(
      "../public/",
      import.meta
        .url,
    ),
  );

const BOOKED_AT =
  "2026-12-01T09:00:00.000Z";
const EVENT_START =
  "2026-12-20T17:00:00.000Z";

describe("Build 9: QR ticket HTTP routes", () => {
  let server;
  let base;
  let repo;
  let attendee;
  let anotherAttendee;
  let staff;
  let bookingService;

  before(
    async () => {
      repo =
        createMemoryRepository();

      attendee =
        await makeUser(
          repo,
          {
            name: "Ticket Attendee",
            role: "attendee",
          },
        );

      anotherAttendee =
        await makeUser(
          repo,
          {
            name: "Another Attendee",
            role: "attendee",
          },
        );

      staff =
        await makeUser(
          repo,
          {
            name: "Ticket Staff",
            role: "staff",
          },
        );

      await repo.insertEvent(
        {
          id: "build9-event",
          organizerId:
            "organizer-1",
          title:
            "Build 9 Test Event",
          city: "Lagos",
          venue:
            "Test Hall",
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
          id: "build9-tier",
          eventId:
            "build9-event",
          name: "General",
          priceCents: 5000,
          capacity: 100,
          sold: 0,
        },
      );

      bookingService =
        createBookingService(
          {
            repo,
            gateway:
              createMockPaymentGateway(),
            now: () =>
              new Date(
                BOOKED_AT,
              ).getTime(),
          },
        );

      server =
        createApp(
          {
            publicDir:
              PUBLIC_DIR,
            repo,
            tokenSecret:
              TEST_SECRET,
            gateway:
              createMockPaymentGateway(),
            logger:
              {
                error() {},
              },
          },
        );

      await new Promise(
        (
          resolve,
        ) => {
          server.listen(
            0,
            resolve,
          );
        },
      );

      base = `http://127.0.0.1:${server.address().port}`;
    },
  );

  after(
    async () => {
      if (
        server?.listening
      ) {
        await new Promise(
          (
            resolve,
            reject,
          ) => {
            server.close(
              (
                error,
              ) => {
                if (
                  error
                )
                  reject(
                    error,
                  );
                else
                  resolve();
              },
            );
          },
        );
      }
    },
  );

  async function createPaidBooking(
    quantity = 1,
  ) {
    const booking =
      await bookingService.book(
        attendee
          .user
          .id,
        {
          eventId:
            "build9-event",
          tierId:
            "build9-tier",
          quantity,
        },
      );

    await bookingService.pay(
      attendee
        .user
        .id,
      booking.reference,
    );

    return booking;
  }

  async function tokenForBooking(
    booking,
  ) {
    const tickets =
      await repo.listTicketsByBooking(
        booking.reference,
      );

    assert.ok(
      tickets.length >
        0,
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
            TEST_SECRET,
        },
      );

    return {
      ticket,
      token,
    };
  }

  async function api(
    method,
    path,
    {
      token,
      body,
    } = {},
  ) {
    const response =
      await fetch(
        base +
          path,
        {
          method,
          headers:
            {
              ...(token
                ? {
                    authorization: `Bearer ${token}`,
                  }
                : {}),
              ...(body
                ? {
                    "content-type":
                      "application/json",
                  }
                : {}),
            },
          body: body
            ? JSON.stringify(
                body,
              )
            : undefined,
        },
      );

    const json =
      await response.json();

    return {
      status:
        response.status,
      json,
      headers:
        response.headers,
    };
  }

  test("attendee can retrieve their paid booking QR tickets", async () => {
    const booking =
      await createPaidBooking(
        2,
      );

    const result =
      await api(
        "GET",
        `/api/bookings/${booking.reference}/tickets`,
        {
          token:
            attendee.token,
        },
      );

    assert.equal(
      result.status,
      200,
    );
    assert.equal(
      result
        .json
        .tickets
        .length,
      2,
    );

    assert.ok(
      result.json.tickets.every(
        (
          ticket,
        ) =>
          ticket.bookingReference ===
          booking.reference,
      ),
    );

    assert.ok(
      result.json.tickets.every(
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

  test("attendee cannot retrieve another attendee's tickets", async () => {
    const booking =
      await createPaidBooking();

    const result =
      await api(
        "GET",
        `/api/bookings/${booking.reference}/tickets`,
        {
          token:
            anotherAttendee.token,
        },
      );

    assert.equal(
      result.status,
      403,
    );
    assert.equal(
      result
        .json
        .error
        .code,
      "FORBIDDEN",
    );
  });

  test("staff can check in a valid signed QR ticket", async () => {
    const booking =
      await createPaidBooking();

    const {
      ticket,
      token,
    } =
      await tokenForBooking(
        booking,
      );

    const result =
      await api(
        "POST",
        "/api/staff/check-in",
        {
          token:
            staff.token,
          body: {
            token,
          },
        },
      );

    assert.equal(
      result.status,
      200,
    );
    assert.equal(
      result
        .json
        .success,
      true,
    );
    assert.equal(
      result
        .json
        .ticketId,
      ticket.id,
    );

    const savedTicket =
      await repo.getTicketById(
        ticket.id,
      );

    assert.equal(
      savedTicket.status,
      "checked_in",
    );
  });

  test("attendee cannot use the staff check-in endpoint", async () => {
    const booking =
      await createPaidBooking();

    const {
      token,
    } =
      await tokenForBooking(
        booking,
      );

    const result =
      await api(
        "POST",
        "/api/staff/check-in",
        {
          token:
            attendee.token,
          body: {
            token,
          },
        },
      );

    assert.equal(
      result.status,
      403,
    );
    assert.equal(
      result
        .json
        .error
        .code,
      "FORBIDDEN",
    );
  });

  test("forged QR ticket is rejected over HTTP", async () => {
    const booking =
      await createPaidBooking();

    const {
      ticket,
      token,
    } =
      await tokenForBooking(
        booking,
      );

    const forgedToken = `${token}changed`;

    const result =
      await api(
        "POST",
        "/api/staff/check-in",
        {
          token:
            staff.token,
          body: {
            token:
              forgedToken,
          },
        },
      );

    assert.equal(
      result.status,
      400,
    );
    assert.equal(
      result
        .json
        .error
        .code,
      "INVALID_TICKET",
    );

    const savedTicket =
      await repo.getTicketById(
        ticket.id,
      );

    assert.equal(
      savedTicket.status,
      "valid",
    );
  });

  test("the same QR ticket cannot be checked in twice", async () => {
    const booking =
      await createPaidBooking();

    const {
      ticket,
      token,
    } =
      await tokenForBooking(
        booking,
      );

    const firstScan =
      await api(
        "POST",
        "/api/staff/check-in",
        {
          token:
            staff.token,
          body: {
            token,
          },
        },
      );

    assert.equal(
      firstScan.status,
      200,
    );

    const secondScan =
      await api(
        "POST",
        "/api/staff/check-in",
        {
          token:
            staff.token,
          body: {
            token,
          },
        },
      );

    assert.equal(
      secondScan.status,
      409,
    );
    assert.equal(
      secondScan
        .json
        .error
        .code,
      "ALREADY_CHECKED_IN",
    );

    const savedTicket =
      await repo.getTicketById(
        ticket.id,
      );

    assert.equal(
      savedTicket.status,
      "checked_in",
    );
  });

  test("security headers are included in HTTP responses", async () => {
    const result =
      await api(
        "GET",
        "/health",
      );

    assert.equal(
      result.status,
      200,
    );

    assert.equal(
      result.headers.get(
        "x-content-type-options",
      ),
      "nosniff",
    );

    assert.equal(
      result.headers.get(
        "x-frame-options",
      ),
      "DENY",
    );

    assert.equal(
      result.headers.get(
        "referrer-policy",
      ),
      "strict-origin-when-cross-origin",
    );

    assert.ok(
      result.headers.get(
        "content-security-policy",
      ),
    );

    assert.equal(
      result.headers.get(
        "cross-origin-resource-policy",
      ),
      "same-origin",
    );
  });
});
