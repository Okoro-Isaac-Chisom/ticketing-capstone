import { DomainError } from "../domain/errors.js";

// The in-memory repository: the ONLY place that knows how data is stored.
// Services receive it as an argument and call these async methods, so in
// Build 5 we can swap in a SQLite repository without touching the services.
//
// Every method returns COPIES (structuredClone) so a caller can never change
// stored data by accident; to save a change you must call an update method.

export function createMemoryRepository() {
  const events =
    new Map();
  const tiers =
    new Map();
  const bookings =
    new Map();
  const byReference =
    new Map();
  const users =
    new Map();
  const userByEmail =
    new Map();
  const waitlist =
    new Map();

  // Build 9: individual tickets issued after successful payment.
  const tickets =
    new Map();

  const copy =
    (
      value,
    ) =>
      value ===
      undefined
        ? undefined
        : structuredClone(
            value,
          );

  // Updating something that does not exist is a bug in OUR code, not bad user input.
  const mustExist =
    (
      map,
      record,
      what,
    ) => {
      if (
        !map.has(
          record.id,
        )
      ) {
        throw new Error(
          `Cannot update missing ${what} ${record.id}`,
        );
      }
    };

  return {
    // ----- events -----

    async insertEvent(
      event,
    ) {
      events.set(
        event.id,
        copy(
          event,
        ),
      );
      return copy(
        event,
      );
    },

    async getEvent(
      id,
    ) {
      return copy(
        events.get(
          id,
        ),
      );
    },

    async updateEvent(
      event,
    ) {
      mustExist(
        events,
        event,
        "event",
      );
      events.set(
        event.id,
        copy(
          event,
        ),
      );
      return copy(
        event,
      );
    },

    async listEvents() {
      return [
        ...events.values(),
      ].map(
        copy,
      );
    },

    // ----- tiers -----

    async insertTier(
      tier,
    ) {
      tiers.set(
        tier.id,
        copy(
          tier,
        ),
      );
      return copy(
        tier,
      );
    },

    async getTier(
      id,
    ) {
      return copy(
        tiers.get(
          id,
        ),
      );
    },

    async listTiers() {
      return [
        ...tiers.values(),
      ].map(
        copy,
      );
    },

    async listTiersByEvent(
      eventId,
    ) {
      return [
        ...tiers.values(),
      ]
        .filter(
          (
            tier,
          ) =>
            tier.eventId ===
            eventId,
        )
        .map(
          copy,
        );
    },

    // Take quantity seats if enough are left.
    // The check and change happen without an await between them.

    async reserveSeats(
      tierId,
      quantity,
    ) {
      const tier =
        tiers.get(
          tierId,
        );

      if (
        !tier ||
        tier.sold +
          quantity >
          tier.capacity
      ) {
        return false;
      }

      tier.sold +=
        quantity;
      return true;
    },

    async releaseSeats(
      tierId,
      quantity,
    ) {
      const tier =
        tiers.get(
          tierId,
        );

      if (
        !tier ||
        tier.sold -
          quantity <
          0
      ) {
        return false;
      }

      tier.sold -=
        quantity;
      return true;
    },

    // ----- users -----

    async insertUser(
      user,
    ) {
      if (
        userByEmail.has(
          user.email,
        )
      ) {
        throw new DomainError(
          "EMAIL_TAKEN",
          "That email is already registered",
        );
      }

      users.set(
        user.id,
        copy(
          user,
        ),
      );
      userByEmail.set(
        user.email,
        user.id,
      );

      return copy(
        user,
      );
    },

    async getUserById(
      id,
    ) {
      return copy(
        users.get(
          id,
        ),
      );
    },

    async getUserByEmail(
      email,
    ) {
      return copy(
        users.get(
          userByEmail.get(
            email,
          ),
        ),
      );
    },

    // ----- bookings -----

    async insertBooking(
      booking,
    ) {
      bookings.set(
        booking.id,
        copy(
          booking,
        ),
      );
      byReference.set(
        booking.reference,
        booking.id,
      );

      return copy(
        booking,
      );
    },

    // A person's own bookings, newest first.
    async listBookingsByUser(
      userId,
    ) {
      return [
        ...bookings.values(),
      ]
        .filter(
          (
            booking,
          ) =>
            booking.userId ===
            userId,
        )
        .reverse()
        .sort(
          (
            a,
            b,
          ) =>
            b.createdAt.localeCompare(
              a.createdAt,
            ),
        )
        .map(
          copy,
        );
    },

    async getBookingByReference(
      reference,
    ) {
      return copy(
        bookings.get(
          byReference.get(
            reference,
          ),
        ),
      );
    },

    // Change status only if it is still `from`.
    // Optional charge/refund details are saved in the same step.

    async transitionBooking(
      reference,
      from,
      to,
      {
        chargeId = null,
        refundCents = null,
        refundId = null,
      } = {},
    ) {
      const booking =
        bookings.get(
          byReference.get(
            reference,
          ),
        );

      if (
        !booking ||
        booking.status !==
          from
      ) {
        return false;
      }

      booking.status =
        to;

      if (
        chargeId !==
        null
      ) {
        booking.chargeId =
          chargeId;
      }

      if (
        refundCents !==
        null
      ) {
        booking.refundCents =
          refundCents;
      }

      if (
        refundId !==
        null
      ) {
        booking.refundId =
          refundId;
      }

      return true;
    },

    // Unpaid bookings whose expiry time is at or before nowIso.

    async listExpiredPending(
      nowIso,
    ) {
      return [
        ...bookings.values(),
      ]
        .filter(
          (
            booking,
          ) =>
            booking.status ===
              "pending" &&
            booking.expiresAt &&
            booking.expiresAt <=
              nowIso,
        )
        .sort(
          (
            a,
            b,
          ) =>
            a.expiresAt.localeCompare(
              b.expiresAt,
            ),
        )
        .map(
          copy,
        );
    },

    async updateBooking(
      booking,
    ) {
      mustExist(
        bookings,
        booking,
        "booking",
      );

      bookings.set(
        booking.id,
        copy(
          booking,
        ),
      );
      return copy(
        booking,
      );
    },

    // ----- Build 9: tickets and check-in -----

    // Complete payment and create all tickets together.
    // No await occurs between the checks and changes.

    async completePayment(
      reference,
      chargeId,
      newTickets,
    ) {
      const bookingId =
        byReference.get(
          reference,
        );
      const booking =
        bookings.get(
          bookingId,
        );

      if (
        !booking ||
        booking.status !==
          "pending"
      ) {
        return false;
      }

      if (
        !Array.isArray(
          newTickets,
        )
      ) {
        throw new TypeError(
          "Tickets must be an array",
        );
      }

      if (
        newTickets.length !==
        booking.quantity
      ) {
        throw new Error(
          "Ticket count must match booking quantity",
        );
      }

      if (
        [
          ...tickets.values(),
        ].some(
          (
            ticket,
          ) =>
            ticket.bookingReference ===
            reference,
        )
      ) {
        throw new Error(
          "Tickets already exist for this booking",
        );
      }

      const newIds =
        new Set();

      for (const ticket of newTickets) {
        if (
          !ticket.id
        ) {
          throw new Error(
            "Every ticket must have an ID",
          );
        }

        if (
          ticket.bookingReference !==
          reference
        ) {
          throw new Error(
            "Ticket booking reference does not match",
          );
        }

        if (
          tickets.has(
            ticket.id,
          ) ||
          newIds.has(
            ticket.id,
          )
        ) {
          throw new Error(
            `Ticket already exists: ${ticket.id}`,
          );
        }

        newIds.add(
          ticket.id,
        );
      }

      // All checks have passed. Now update the booking and save tickets.
      bookings.set(
        bookingId,
        {
          ...booking,
          status:
            "paid",
          chargeId,
        },
      );

      for (const ticket of newTickets) {
        tickets.set(
          ticket.id,
          copy(
            ticket,
          ),
        );
      }

      return true;
    },

    async getTicketById(
      id,
    ) {
      return copy(
        tickets.get(
          id,
        ),
      );
    },

    async listTicketsByBooking(
      reference,
    ) {
      return [
        ...tickets.values(),
      ]
        .filter(
          (
            ticket,
          ) =>
            ticket.bookingReference ===
            reference,
        )
        .map(
          copy,
        );
    },

    // A ticket can only be checked in once.

    async checkInTicket(
      id,
      checkedInAt,
    ) {
      const ticket =
        tickets.get(
          id,
        );

      if (
        !ticket ||
        ticket.status !==
          "valid"
      ) {
        return false;
      }

      tickets.set(
        id,
        {
          ...ticket,
          status:
            "checked_in",
          checkedInAt,
        },
      );

      return true;
    },

    // ----- waitlist -----

    async insertWaitlistEntry(
      entry,
    ) {
      // Same guard as the SQLite partial unique index:
      // one ACTIVE entry per person and tier.

      const active =
        [
          ...waitlist.values(),
        ].some(
          (
            item,
          ) =>
            item.tierId ===
              entry.tierId &&
            item.userId ===
              entry.userId &&
            (item.status ===
              "waiting" ||
              item.status ===
                "offered"),
        );

      if (
        active
      ) {
        throw new DomainError(
          "ALREADY_ON_WAITLIST",
          "You are already on the waitlist for this ticket type",
        );
      }

      waitlist.set(
        entry.id,
        copy(
          entry,
        ),
      );
      return copy(
        entry,
      );
    },

    async getWaitlistEntry(
      id,
    ) {
      return copy(
        waitlist.get(
          id,
        ),
      );
    },

    // Everyone who ever joined this tier, in the order they joined.

    async listWaitlistByTier(
      tierId,
    ) {
      return [
        ...waitlist.values(),
      ]
        .filter(
          (
            entry,
          ) =>
            entry.tierId ===
            tierId,
        )
        .map(
          copy,
        );
    },

    // One person's entries, newest first.

    async listWaitlistByUser(
      userId,
    ) {
      return [
        ...waitlist.values(),
      ]
        .filter(
          (
            entry,
          ) =>
            entry.userId ===
            userId,
        )
        .reverse()
        .map(
          copy,
        );
    },

    // Same contract as transitionBooking:
    // true = we made the move; false = someone else got there first.

    async transitionWaitlist(
      id,
      from,
      to,
      {
        bookingReference = null,
        offerExpiresAt = null,
      } = {},
    ) {
      const entry =
        waitlist.get(
          id,
        );

      if (
        !entry ||
        entry.status !==
          from
      ) {
        return false;
      }

      entry.status =
        to;

      if (
        bookingReference !==
        null
      ) {
        entry.bookingReference =
          bookingReference;
      }

      if (
        offerExpiresAt !==
        null
      ) {
        entry.offerExpiresAt =
          offerExpiresAt;
      }

      return true;
    },
  };
}
