import {
  listMyBookings,
  cancelBooking,
  getMyTickets,
  ApiError,
} from "../api.js";

import {
  getSession,
  redirectToLogin,
} from "../session.js";

import {
  el,
  clear,
} from "../ui.js";

import {
  formatPrice,
  formatDate,
} from "../format.js";

const STATUS_TEXT =
  {
    pending:
      "Not paid yet",
    paid: "Paid",
    cancelled:
      "Cancelled",
    refunded:
      "Refunded",
    checked_in:
      "Checked in",
  };

// My tickets: the logged-in attendee's own bookings.
export async function initTickets({
  root = document.querySelector(
    "#app",
  ),
  redirect = redirectToLogin,
} = {}) {
  const user =
    getSession()
      ?.user;

  if (
    !user
  ) {
    return redirect();
  }

  if (
    user.role !==
    "attendee"
  ) {
    return show(
      "My tickets is for attendee accounts. Log in with an attendee account to see tickets.",
    );
  }

  function show(
    message,
  ) {
    clear(
      root,
    );
    root.removeAttribute(
      "aria-busy",
    );

    root.append(
      el(
        "h1",
        {
          text: "My tickets",
        },
      ),
      el(
        "p",
        {
          class:
            "form-error",
          role: "alert",
          text: message,
        },
      ),
    );
  }

  const message =
    el(
      "p",
      {
        class:
          "form-error",
        role: "alert",
      },
    );

  function card(
    booking,
  ) {
    const children =
      [
        el(
          "h2",
          {},
          [
            el(
              "a",
              {
                href: `/event.html?id=${encodeURIComponent(booking.eventId)}`,
                text:
                  booking.eventTitle ??
                  "Event",
              },
            ),
          ],
        ),

        el(
          "p",
          {
            class:
              "meta",
            text: booking.eventStartsAt
              ? formatDate(
                  booking.eventStartsAt,
                )
              : "",
          },
        ),

        el(
          "p",
          {
            text: `${booking.quantity} × ${
              booking.tierName ??
              "ticket"
            } · ${formatPrice(booking.totalCents)}`,
          },
        ),

        el(
          "p",
          {},
          [
            "Booking reference: ",
            el(
              "strong",
              {
                text: booking.reference,
              },
            ),
          ],
        ),

        el(
          "span",
          {
            class: `badge status-${booking.status}`,
            text:
              STATUS_TEXT[
                booking
                  .status
              ] ??
              booking.status,
          },
        ),
      ];

    // Only paid bookings can have QR tickets.
    if (
      booking.status ===
      "paid"
    ) {
      const qrSection =
        el(
          "section",
          {
            class:
              "qr-ticket-section",
          },
        );

      qrSection.append(
        el(
          "h3",
          {
            text: "Your QR tickets",
          },
        ),

        el(
          "p",
          {
            text: "Show each QR code to event staff when you arrive.",
          },
        ),
      );

      const qrList =
        el(
          "div",
          {
            class:
              "qr-ticket-list",
          },
        );

      const loading =
        el(
          "p",
          {
            text: "Loading your QR codes...",
          },
        );

      qrSection.append(
        loading,
        qrList,
      );
      children.push(
        qrSection,
      );

      // Load QR tickets for this booking.
      getMyTickets(
        booking.reference,
      )
        .then(
          ({
            tickets,
          }) => {
            loading.remove();

            if (
              !tickets ||
              tickets.length ===
                0
            ) {
              qrList.append(
                el(
                  "p",
                  {
                    text: "No QR tickets were found for this booking.",
                  },
                ),
              );

              return;
            }

            tickets.forEach(
              (
                ticket,
                index,
              ) => {
                const ticketCard =
                  el(
                    "article",
                    {
                      class:
                        "qr-ticket-card",
                    },
                  );

                ticketCard.append(
                  el(
                    "h4",
                    {
                      text: `Ticket ${index + 1}`,
                    },
                  ),

                  el(
                    "img",
                    {
                      src: ticket.qrCode,
                      alt: `QR code for ticket ${index + 1}`,
                      class:
                        "ticket-qr-image",
                      width:
                        "220",
                      height:
                        "220",
                    },
                  ),

                  el(
                    "p",
                    {
                      text: `Ticket status: ${ticket.status}`,
                    },
                  ),

                  el(
                    "p",
                    {
                      text: `Ticket ID: ${ticket.id}`,
                    },
                  ),
                );

                qrList.append(
                  ticketCard,
                );
              },
            );
          },
        )
        .catch(
          (
            err,
          ) => {
            loading.textContent =
              err instanceof
              ApiError
                ? err.message
                : "Could not load QR tickets. Please refresh the page.";
          },
        );
    }

    // Keep the existing cancellation feature for pending bookings.
    if (
      booking.status ===
      "pending"
    ) {
      const cancel =
        el(
          "button",
          {
            type: "button",
            class:
              "button",
            text: "Cancel booking",

            onclick:
              async () => {
                cancel.disabled = true;

                try {
                  await cancelBooking(
                    booking.reference,
                  );
                  await load();
                } catch (err) {
                  message.textContent =
                    err instanceof
                    ApiError
                      ? err.message
                      : "Could not cancel. Please try again.";

                  cancel.disabled = false;
                }
              },
          },
        );

      children.push(
        el(
          "div",
          {
            class:
              "actions",
          },
          [
            cancel,
          ],
        ),
      );
    }

    return el(
      "li",
      {
        class: `booking-card status-${booking.status}`,
      },
      children,
    );
  }

  async function load() {
    root.setAttribute(
      "aria-busy",
      "true",
    );
    clear(
      root,
    );

    root.append(
      el(
        "h1",
        {
          text: "My tickets",
        },
      ),

      message,
    );

    try {
      const {
        bookings,
      } =
        await listMyBookings();

      message.textContent =
        "";

      if (
        bookings.length ===
        0
      ) {
        root.append(
          el(
            "p",
            {},
            [
              "You have no bookings yet. ",

              el(
                "a",
                {
                  href: "/index.html",
                  text: "Browse events",
                },
              ),

              ".",
            ],
          ),
        );
      } else {
        root.append(
          el(
            "ul",
            {
              class:
                "booking-list",
            },
            bookings.map(
              card,
            ),
          ),
        );
      }
    } catch (err) {
      if (
        err instanceof
          ApiError &&
        err.code ===
          "UNAUTHENTICATED"
      ) {
        return redirect();
      }

      message.textContent =
        err instanceof
        ApiError
          ? err.message
          : "Could not load your bookings.";
    } finally {
      root.removeAttribute(
        "aria-busy",
      );
    }
  }

  await load();
}

