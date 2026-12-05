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

// Use cases for bookings. The repository, payment gateway and clock are passed in.
// `now` returns milliseconds (Date.now by default).
// `onSeatsReleased(tierId)` lets the waitlist offer seats again.
export function createBookingService({
  repo,
  gateway,
  now = Date.now,
  onSeatsReleased = async () => {},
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
    ) {
      throw new DomainError(
        "NOT_FOUND",
        `Booking ${reference} not found`,
      );
    }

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

  // An unpaid booking whose time is up.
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

  // Tell the waitlist that seats are free.
  async function seatsReleased(
    tierId,
  ) {
    try {
      await onSeatsReleased(
        tierId,
      );
    } catch {
      // Intentionally ignored.
    }
  }

  // Cancel ONE overdue booking and give its seats back.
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
    ) {
      await repo.releaseSeats(
        booking.tierId,
        booking.quantity,
      );
      await seatsReleased(
        booking.tierId,
      );
    }

    return won;
  }

  // Release every unpaid booking whose time is up.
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
      ) {
        released += 1;
      }
    }

    return released;
  }

  // Cancel a PAID booking and process its refund.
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

    const target =
      refundCents >
      0
        ? BOOKING_STATES.REFUNDED
        : BOOKING_STATES.CANCELLED;

    assertTransition(
      booking.status,
      target,
    );

    // Claim the booking FIRST so simultaneous cancellations cannot refund twice.
    const won =
      await repo.transitionBooking(
        booking.reference,
        BOOKING_STATES.PAID,
        target,
      );

    if (
      !won
    ) {
      const latest =
        await repo.getBookingByReference(
          booking.reference,
        );

      throw latest.status ===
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
        // Restore the booking if the refund provider fails.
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
    await seatsReleased(
      booking.tierId,
    );

    return repo.getBookingByReference(
      booking.reference,
    );
  }

  return {
    expireOverdue,

    // S06 + S08: reserve seats using one atomic repository operation.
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
      ) {
        throw new DomainError(
          "NOT_FOUND",
          `Event ${eventId} not found`,
        );
      }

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
      ) {
        throw new DomainError(
          "NOT_FOUND",
          `Tier ${tierId} not found`,
        );
      }

      // Release expired holds before trying to reserve seats.
      await expireOverdue();

      let reference =
        newReference();

      while (
        await repo.getBookingByReference(
          reference,
        )
      ) {
        reference =
          newReference();
      }

      if (
        !(await repo.reserveSeats(
          tierId,
          quantity,
        ))
      ) {
        const latest =
          await repo.getTier(
            tierId,
          );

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
              quantity,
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
        );
        throw err;
      }
    },

    // S07 + S09: pay for a booking and create its individual tickets.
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

      // An expired booking cannot be paid.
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

      // Check the transition before charging.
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

      if (
        !result.ok
      ) {
        throw new DomainError(
          "PAYMENT_DECLINED",
          result.reason,
        );
      }

      // Create one individual ticket for every ticket purchased.
      const at =
        currentTime();

      const tickets =
        Array.from(
          {
            length:
              booking.quantity,
          },
          () => ({
            id: newId(),
            bookingReference:
              booking.reference,
            status:
              "valid",
            createdAt:
              at.toISOString(),
            checkedInAt:
              null,
          }),
        );

      // Save the paid booking and ALL its tickets atomically.
      let moved;

      try {
        moved =
          await repo.completePayment(
            reference,
            result.chargeId,
            tickets,
          );
      } catch (error) {
        // Saving failed after the card was charged. Attempt to return the money.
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

        if (
          !back.ok
        ) {
          throw new DomainError(
            "INVALID_STATE",
            "Payment succeeded but ticket creation failed, and the charge could not be returned automatically",
          );
        }

        throw error;
      }

      if (
        !moved
      ) {
        // The booking changed while payment was processing.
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
      ) {
        return cancelPaid(
          booking,
        );
      }

      assertTransition(
        booking.status,
        BOOKING_STATES.CANCELLED,
      );

      const won =
        await repo.transitionBooking(
          reference,
          booking.status,
          BOOKING_STATES.CANCELLED,
        );

      if (
        !won
      ) {
        const latest =
          await repo.getBookingByReference(
            reference,
          );

        throw latest.status ===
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
      await seatsReleased(
        booking.tierId,
      );

      return repo.getBookingByReference(
        reference,
      );
    },

    // A person's OWN bookings, newest first.
    async listForUser(
      userId,
    ) {
      await expireOverdue();

      const bookings =
        await repo.listBookingsByUser(
          userId,
        );

      return Promise.all(
        bookings.map(
          async (
            booking,
          ) => {
            const [
              event,
              tier,
            ] =
              await Promise.all(
                [
                  repo.getEvent(
                    booking.eventId,
                  ),
                  repo.getTier(
                    booking.tierId,
                  ),
                ],
              );

            return {
              ...booking,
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
