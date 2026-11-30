import { DomainError } from "../domain/errors.js";
import {
  newId,
  newReference,
} from "../domain/ids.js";
import { requireText } from "../domain/validation.js";
import {
  validateQuantity,
  seatsLeft,
} from "../domain/rules.js";
import {
  BOOKING_STATES,
  assertTransition,
} from "../domain/bookingStateMachine.js";
import { calculateRefund } from "../domain/refundPolicy.js";
import { holdExpiry } from "../domain/holdPolicy.js";

// Use cases for bookings. The repository, the payment gateway and the clock are passed in.
// `now` is a function that returns milliseconds (Date.now by default); tests pass a fake one.
export function createBookingService({
  repo,
  gateway,
  now = Date.now,
}) {
  const currentTime =
    () =>
      new Date(
        now(),
      );

  async function loadBooking(
    reference,
  ) {
    const booking =
      await repo.getBookingByReference(
        reference,
      );
    if (
      !booking
    )
      throw new DomainError(
        "NOT_FOUND",
        `Booking ${reference} not found`,
      );
    return booking;
  }

  // A booking can only be used by the person who made it.
  function assertOwner(
    booking,
    userId,
  ) {
    if (
      booking.userId !==
      userId
    ) {
      throw new DomainError(
        "FORBIDDEN",
        "This booking belongs to someone else",
      );
    }
  }

  // An unpaid booking whose time is up. ISO dates in UTC compare correctly as text.
  function isOverdue(
    booking,
    at,
  ) {
    return (
      booking.status ===
        BOOKING_STATES.PENDING &&
      Boolean(
        booking.expiresAt,
      ) &&
      booking.expiresAt <=
        at.toISOString()
    );
  }

  // Cancel ONE overdue booking and give its seats back. Only one caller can win the
  // pending -> cancelled move, so the seats are released exactly once.
  async function expireBooking(
    booking,
  ) {
    const won =
      await repo.transitionBooking(
        booking.reference,
        BOOKING_STATES.PENDING,
        BOOKING_STATES.CANCELLED,
      );
    if (
      won
    )
      await repo.releaseSeats(
        booking.tierId,
        booking.quantity,
      );
    return won;
  }

  // Release every unpaid booking whose time is up. Returns how many were released.
  async function expireOverdue() {
    const overdue =
      await repo.listExpiredPending(
        currentTime().toISOString(),
      );
    let released = 0;
    for (const booking of overdue) {
      if (
        await expireBooking(
          booking,
        )
      )
        released += 1;
    }
    return released;
  }

  // Cancel a PAID booking: work out the refund, send the money back, release the seats.
  async function cancelPaid(
    booking,
  ) {
    const at =
      currentTime();
    const event =
      await repo.getEvent(
        booking.eventId,
      );
    if (
      Date.parse(
        event.startsAt,
      ) <=
      at.getTime()
    ) {
      throw new DomainError(
        "INVALID_STATE",
        "The event has already started, so this booking can no longer be cancelled",
      );
    }
    const {
      refundCents,
    } =
      calculateRefund(
        {
          totalCents:
            booking.totalCents,
          eventStartsAt:
            event.startsAt,
          now: at,
        },
      );
    // Money going back means "refunded". A late cancel with nothing to return is just "cancelled".
    const target =
      refundCents >
      0
        ? BOOKING_STATES.REFUNDED
        : BOOKING_STATES.CANCELLED;
    assertTransition(
      booking.status,
      target,
    );

    // Claim the booking FIRST. Only one of two simultaneous cancels can win this move,
    // so the money is sent back once and the seats are released once.
    const won =
      await repo.transitionBooking(
        booking.reference,
        BOOKING_STATES.PAID,
        target,
      );
    if (
      !won
    ) {
      const now2 =
        await repo.getBookingByReference(
          booking.reference,
        );
      throw now2.status ===
        BOOKING_STATES.CANCELLED
        ? new DomainError(
            "ALREADY_CANCELLED",
            "Booking is already cancelled",
          )
        : new DomainError(
            "INVALID_STATE",
            "The booking changed; please try again",
          );
    }

    if (
      refundCents >
      0
    ) {
      const sent =
        await gateway.refund(
          {
            chargeId:
              booking.chargeId,
            amountCents:
              refundCents,
            reference:
              booking.reference,
          },
        );
      if (
        !sent.ok
      ) {
        // The provider could not send the money. Put the booking back exactly as it was,
        // keep the seats taken, and let the person try again.
        await repo.transitionBooking(
          booking.reference,
          BOOKING_STATES.REFUNDED,
          BOOKING_STATES.PAID,
        );
        throw new DomainError(
          "REFUND_FAILED",
          "The refund could not be processed. Your booking is unchanged; please try again",
        );
      }
      // Record what was returned. Same status to same status: it only saves the two details.
      await repo.transitionBooking(
        booking.reference,
        BOOKING_STATES.REFUNDED,
        BOOKING_STATES.REFUNDED,
        {
          refundCents,
          refundId:
            sent.refundId,
        },
      );
    }
    await repo.releaseSeats(
      booking.tierId,
      booking.quantity,
    );
    return repo.getBookingByReference(
      booking.reference,
    );
  }

  return {
    expireOverdue,

    // S06 + S08. The seats are taken by ONE atomic repository call (reserveSeats).
    // We do NOT read the tier, check, and then save: another request could slip in
    // between those steps and both would get the last seat.
    async book(
      userId,
      {
        eventId,
        tierId,
        quantity,
      } = {},
    ) {
      requireText(
        eventId,
        "eventId",
      );
      requireText(
        tierId,
        "tierId",
      );
      validateQuantity(
        quantity,
      );

      const event =
        await repo.getEvent(
          eventId,
        );
      if (
        !event
      )
        throw new DomainError(
          "NOT_FOUND",
          `Event ${eventId} not found`,
        );
      if (
        event.status !==
        "PUBLISHED"
      ) {
        throw new DomainError(
          "INVALID_STATE",
          "Tickets can only be booked for a published event",
        );
      }
      const tier =
        await repo.getTier(
          tierId,
        );
      if (
        !tier ||
        tier.eventId !==
          eventId
      )
        throw new DomainError(
          "NOT_FOUND",
          `Tier ${tierId} not found`,
        );

      // Seats held by unpaid bookings that ran out of time go back on sale BEFORE we count.
      await expireOverdue();

      let reference =
        newReference();
      while (
        await repo.getBookingByReference(
          reference,
        )
      )
        reference =
          newReference(); // avoid a clash

      // Win the seats or lose them: no in-between.
      if (
        !(await repo.reserveSeats(
          tierId,
          quantity,
        ))
      ) {
        const latest =
          await repo.getTier(
            tierId,
          ); // only used for a helpful message
        throw new DomainError(
          "SOLD_OUT",
          `Only ${seatsLeft(latest)} ticket(s) left in ${tier.name}`,
        );
      }

      const at =
        currentTime();
      try {
        return await repo.insertBooking(
          {
            id: newId(),
            reference,
            userId,
            eventId,
            tierId,
            quantity,
            totalCents:
              tier.priceCents *
              quantity, // whole cents, integer math
            status:
              BOOKING_STATES.PENDING,
            createdAt:
              at.toISOString(),
            expiresAt:
              holdExpiry(
                at,
              ),
          },
        );
      } catch (err) {
        await repo.releaseSeats(
          tierId,
          quantity,
        ); // the booking was not saved, so give the seats back
        throw err;
      }
    },

    // S07. mockCard is "success" (default) or "declined". It is NOT a card number.
    async pay(
      userId,
      reference,
      {
        mockCard = "success",
      } = {},
    ) {
      if (
        mockCard !==
          "success" &&
        mockCard !==
          "declined"
      ) {
        throw new DomainError(
          "VALIDATION",
          'mockCard must be "success" or "declined"',
        );
      }
      const booking =
        await loadBooking(
          reference,
        );
      assertOwner(
        booking,
        userId,
      );

      // Too late to pay: release the seats now and never reach the gateway.
      if (
        isOverdue(
          booking,
          currentTime(),
        )
      ) {
        await expireBooking(
          booking,
        );
        throw new DomainError(
          "INVALID_STATE",
          "This booking expired because it was not paid in time",
        );
      }
      // Check the move BEFORE charging: a cancelled or already-paid booking never reaches the gateway.
      assertTransition(
        booking.status,
        BOOKING_STATES.PAID,
      );

      const result =
        await gateway.charge(
          {
            amountCents:
              booking.totalCents,
            reference:
              booking.reference,
            decline:
              mockCard ===
              "declined",
          },
        );
      // A declined card throws and saves nothing: the booking stays pending, so the person can retry.
      if (
        !result.ok
      )
        throw new DomainError(
          "PAYMENT_DECLINED",
          result.reason,
        );

      // Only mark it paid if nobody changed it while we were charging (it expired, was cancelled,
      // or a second pay request got there first).
      const moved =
        await repo.transitionBooking(
          reference,
          BOOKING_STATES.PENDING,
          BOOKING_STATES.PAID,
          {
            chargeId:
              result.chargeId,
          },
        );
      if (
        !moved
      ) {
        // We took money for a booking that can no longer be paid. Give it straight back.
        const back =
          await gateway.refund(
            {
              chargeId:
                result.chargeId,
              amountCents:
                booking.totalCents,
              reference:
                booking.reference,
            },
          );
        throw new DomainError(
          "INVALID_STATE",
          back.ok
            ? "The booking changed while the payment was processed, so the charge was returned"
            : "The booking changed while the payment was processed and the charge could not be returned automatically",
        );
      }
      return repo.getBookingByReference(
        reference,
      );
    },

    // Cancel a booking and release its seats exactly once.
    // Unpaid: just released. Paid: refunded according to the refund policy.
    async cancel(
      userId,
      reference,
    ) {
      const booking =
        await loadBooking(
          reference,
        );
      assertOwner(
        booking,
        userId,
      );
      if (
        booking.status ===
        BOOKING_STATES.CANCELLED
      ) {
        throw new DomainError(
          "ALREADY_CANCELLED",
          "Booking is already cancelled",
        );
      }
      if (
        booking.status ===
        BOOKING_STATES.PAID
      )
        return cancelPaid(
          booking,
        );
      assertTransition(
        booking.status,
        BOOKING_STATES.CANCELLED,
      );

      // Only ONE of two simultaneous cancels can win this move, so seats are released once.
      const won =
        await repo.transitionBooking(
          reference,
          booking.status,
          BOOKING_STATES.CANCELLED,
        );
      if (
        !won
      ) {
        const now2 =
          await repo.getBookingByReference(
            reference,
          );
        throw now2.status ===
          BOOKING_STATES.CANCELLED
          ? new DomainError(
              "ALREADY_CANCELLED",
              "Booking is already cancelled",
            )
          : new DomainError(
              "INVALID_STATE",
              "The booking changed; please try again",
            );
      }
      await repo.releaseSeats(
        booking.tierId,
        booking.quantity,
      );
      return repo.getBookingByReference(
        reference,
      );
    },

    // A person's OWN bookings, newest first, with the event and tier names for display.
    async listForUser(
      userId,
    ) {
      await expireOverdue(); // so a person never sees a hold that has already run out
      const bookings =
        await repo.listBookingsByUser(
          userId,
        );
      return Promise.all(
        bookings.map(
          async (
            b,
          ) => {
            const [
              event,
              tier,
            ] =
              await Promise.all(
                [
                  repo.getEvent(
                    b.eventId,
                  ),
                  repo.getTier(
                    b.tierId,
                  ),
                ],
              );
            return {
              ...b,
              eventTitle:
                event?.title,
              eventStartsAt:
                event?.startsAt,
              tierName:
                tier?.name,
            };
          },
        ),
      );
    },

    async getBooking(
      userId,
      reference,
    ) {
      await expireOverdue();
      const booking =
        await loadBooking(
          reference,
        );
      assertOwner(
        booking,
        userId,
      );
      return booking;
    },
  };
}
