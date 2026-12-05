import QRCode from "qrcode";
import { DomainError } from "../domain/errors.js";
import {
  signTicket,
  verifyTicket,
} from "../lib/ticketToken.js";

export function createTicketService({
  repo,
  tokenSecret,
  now = Date.now,
}) {
  function currentTime() {
    return new Date(
      now(),
    );
  }

  async function getTickets(
    userId,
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
        "Booking not found",
      );
    }

    if (
      booking.userId !==
      userId
    ) {
      throw new DomainError(
        "FORBIDDEN",
        "You cannot access another attendee’s tickets",
      );
    }

    if (
      booking.status !==
      "paid"
    ) {
      throw new DomainError(
        "INVALID_STATE",
        "Tickets are only available for paid bookings",
      );
    }

    const tickets =
      await repo.listTicketsByBooking(
        reference,
      );

    const event =
      await repo.getEvent(
        booking.eventId,
      );

    return Promise.all(
      tickets.map(
        async (
          ticket,
        ) => {
          const token =
            signTicket(
              {
                ticketId:
                  ticket.id,
                bookingReference:
                  ticket.bookingReference,
              },
              {
                secret:
                  tokenSecret,
              },
            );

          const qrCode =
            await QRCode.toDataURL(
              token,
            );

          return {
            id: ticket.id,
            bookingReference:
              ticket.bookingReference,
            status:
              ticket.status,
            createdAt:
              ticket.createdAt,
            checkedInAt:
              ticket.checkedInAt,
            eventTitle:
              event?.title,
            qrCode,
          };
        },
      ),
    );
  }

  async function checkIn(
    token,
  ) {
    // First, verify that the QR code has a valid signature.
    const claims =
      verifyTicket(
        token,
        {
          secret:
            tokenSecret,
        },
      );

    // Then retrieve the actual ticket from the database.
    const ticket =
      await repo.getTicketById(
        claims.ticketId,
      );

    if (
      !ticket ||
      ticket.bookingReference !==
        claims.bookingReference
    ) {
      throw new DomainError(
        "INVALID_TICKET",
        "This ticket does not exist or is invalid",
      );
    }

    // A ticket must belong to a paid booking.
    const booking =
      await repo.getBookingByReference(
        ticket.bookingReference,
      );

    if (
      !booking ||
      booking.status !==
        "paid"
    ) {
      throw new DomainError(
        "INVALID_TICKET",
        "This ticket is no longer valid for entry",
      );
    }

    if (
      ticket.status !==
      "valid"
    ) {
      throw new DomainError(
        "ALREADY_CHECKED_IN",
        "This ticket has already been used",
      );
    }

    const checkedInAt =
      currentTime().toISOString();

    // The repository performs an atomic valid -> checked_in update.
    const checkedIn =
      await repo.checkInTicket(
        ticket.id,
        checkedInAt,
      );

    if (
      !checkedIn
    ) {
      throw new DomainError(
        "ALREADY_CHECKED_IN",
        "This ticket has already been used",
      );
    }

    const event =
      await repo.getEvent(
        booking.eventId,
      );

    return {
      success: true,
      message:
        "Ticket checked in successfully",
      ticketId:
        ticket.id,
      bookingReference:
        ticket.bookingReference,
      eventTitle:
        event?.title,
      checkedInAt,
    };
  }

  return {
    getTickets,
    checkIn,
  };
}
