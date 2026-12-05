import { DomainError } from "../domain/errors.js";

// Route handlers translate HTTP requests into service calls.
// Business rules remain inside the domain and service layers.

function asObject(
  body,
) {
  if (
    body ===
    undefined
  ) {
    return {};
  }

  if (
    body ===
      null ||
    typeof body !==
      "object" ||
    Array.isArray(
      body,
    )
  ) {
    throw new DomainError(
      "VALIDATION",
      "Request body must be a JSON object",
    );
  }

  return body;
}

function criteriaFromQuery(
  query,
) {
  const criteria =
    {};

  for (const key of [
    "q",
    "city",
    "from",
    "to",
  ]) {
    if (
      query.has(
        key,
      )
    ) {
      criteria[
        key
      ] =
        query.get(
          key,
        );
    }
  }

  if (
    query.has(
      "maxPriceCents",
    )
  ) {
    criteria.maxPriceCents =
      Number(
        query.get(
          "maxPriceCents",
        ),
      );
  }

  if (
    query.has(
      "onlyAvailable",
    )
  ) {
    const value =
      query.get(
        "onlyAvailable",
      );

    if (
      value !==
        "true" &&
      value !==
        "false"
    ) {
      throw new DomainError(
        "VALIDATION",
        "onlyAvailable must be true or false",
      );
    }

    criteria.onlyAvailable =
      value ===
      "true";
  }

  return {
    criteria,
    sortBy:
      query.get(
        "sort",
      ) ??
      "date",
  };
}

export function registerRoutes(
  router,
  services,
) {
  // Public health check.
  // This route must also work when services are not supplied.
  router.add(
    "GET",
    "/health",
    async () => ({
      body: {
        status:
          "ok",
      },
    }),
  );

  // Some older tests register only the health route.
  if (
    !services
  ) {
    return;
  }

  const {
    eventService,
    bookingService,
    waitlistService,
    authService,
    ticketService,
    guards,
  } =
    services;

  const {
    requireUser,
    optionalUser,
    requireRole,
  } =
    guards;

  // ----- common role guards -----

  const organizerOnly =
    async (
      req,
    ) =>
      requireRole(
        await requireUser(
          req,
        ),
        "organizer",
      );

  const attendeeOnly =
    async (
      req,
    ) =>
      requireRole(
        await requireUser(
          req,
        ),
        "attendee",
      );

  const staffOnly =
    async (
      req,
    ) =>
      requireRole(
        await requireUser(
          req,
        ),
        "staff",
      );

  // ----- accounts -----

  router.add(
    "POST",
    "/api/auth/signup",
    async ({
      body,
    }) => {
      const data =
        asObject(
          body,
        );

      // Staff accounts must be created by an administrator.
      if (
        data.role ===
        "staff"
      ) {
        throw new DomainError(
          "FORBIDDEN",
          "Staff accounts must be created by an administrator",
        );
      }

      return {
        status: 201,
        body: await authService.signup(
          data,
        ),
      };
    },
  );

  router.add(
    "POST",
    "/api/auth/login",
    async ({
      body,
    }) => ({
      body: await authService.login(
        asObject(
          body,
        ),
      ),
    }),
  );

  router.add(
    "GET",
    "/api/auth/me",
    async ({
      req,
    }) => ({
      body: {
        user: await requireUser(
          req,
        ),
      },
    }),
  );

  // ----- events: organizers -----

  router.add(
    "POST",
    "/api/events",
    async ({
      req,
      body,
    }) => ({
      status: 201,
      body: await eventService.createEvent(
        (
          await organizerOnly(
            req,
          )
        )
          .id,
        asObject(
          body,
        ),
      ),
    }),
  );

  router.add(
    "POST",
    "/api/events/:id/tiers",
    async ({
      req,
      params,
      body,
    }) => ({
      status: 201,
      body: await eventService.addTier(
        (
          await organizerOnly(
            req,
          )
        )
          .id,
        params.id,
        asObject(
          body,
        ),
      ),
    }),
  );

  router.add(
    "POST",
    "/api/events/:id/publish",
    async ({
      req,
      params,
    }) => ({
      body: await eventService.publish(
        (
          await organizerOnly(
            req,
          )
        )
          .id,
        params.id,
      ),
    }),
  );

  router.add(
    "POST",
    "/api/events/:id/unpublish",
    async ({
      req,
      params,
    }) => ({
      body: await eventService.unpublish(
        (
          await organizerOnly(
            req,
          )
        )
          .id,
        params.id,
      ),
    }),
  );

  router.add(
    "GET",
    "/api/my/events",
    async ({
      req,
    }) => ({
      body: {
        events:
          await eventService.listForOrganizer(
            (
              await organizerOnly(
                req,
              )
            )
              .id,
          ),
      },
    }),
  );

  // ----- events: public -----

  router.add(
    "GET",
    "/api/events",
    async ({
      query,
    }) => {
      const {
        criteria,
        sortBy,
      } =
        criteriaFromQuery(
          query,
        );

      return {
        body: {
          events:
            await eventService.searchEvents(
              criteria,
              sortBy,
            ),
        },
      };
    },
  );

  router.add(
    "GET",
    "/api/events/:id",
    async ({
      req,
      params,
    }) => ({
      body: await eventService.getEvent(
        params.id,
        (
          await optionalUser(
            req,
          )
        )
          ?.id,
      ),
    }),
  );

  // ----- bookings: attendees and their own bookings -----

  router.add(
    "GET",
    "/api/bookings",
    async ({
      req,
    }) => ({
      body: {
        bookings:
          await bookingService.listForUser(
            (
              await attendeeOnly(
                req,
              )
            )
              .id,
          ),
      },
    }),
  );

  router.add(
    "POST",
    "/api/bookings",
    async ({
      req,
      body,
    }) => ({
      status: 201,
      body: await bookingService.book(
        (
          await attendeeOnly(
            req,
          )
        )
          .id,
        asObject(
          body,
        ),
      ),
    }),
  );

  router.add(
    "POST",
    "/api/bookings/:reference/pay",
    async ({
      req,
      params,
      body,
    }) => ({
      body: await bookingService.pay(
        (
          await attendeeOnly(
            req,
          )
        )
          .id,
        params.reference,
        asObject(
          body,
        ),
      ),
    }),
  );

  router.add(
    "POST",
    "/api/bookings/:reference/cancel",
    async ({
      req,
      params,
    }) => ({
      body: await bookingService.cancel(
        (
          await attendeeOnly(
            req,
          )
        )
          .id,
        params.reference,
      ),
    }),
  );

  router.add(
    "GET",
    "/api/bookings/:reference",
    async ({
      req,
      params,
    }) => ({
      body: await bookingService.getBooking(
        (
          await attendeeOnly(
            req,
          )
        )
          .id,
        params.reference,
      ),
    }),
  );

  // ----- QR tickets: attendees and their own tickets -----

  router.add(
    "GET",
    "/api/bookings/:reference/tickets",
    async ({
      req,
      params,
    }) => ({
      body: {
        tickets:
          await ticketService.getTickets(
            (
              await attendeeOnly(
                req,
              )
            )
              .id,
            params.reference,
          ),
      },
    }),
  );

  // ----- staff ticket check-in -----

  router.add(
    "POST",
    "/api/staff/check-in",
    async ({
      req,
      body,
    }) => {
      await staffOnly(
        req,
      );

      const data =
        asObject(
          body,
        );

      return {
        body: await ticketService.checkIn(
          data.token,
        ),
      };
    },
  );

  // ----- waitlist: attendees and their own entries -----

  router.add(
    "POST",
    "/api/waitlist",
    async ({
      req,
      body,
    }) => ({
      status: 201,
      body: await waitlistService.join(
        (
          await attendeeOnly(
            req,
          )
        )
          .id,
        asObject(
          body,
        ),
      ),
    }),
  );

  router.add(
    "GET",
    "/api/waitlist",
    async ({
      req,
    }) => ({
      body: {
        entries:
          await waitlistService.listForUser(
            (
              await attendeeOnly(
                req,
              )
            )
              .id,
          ),
      },
    }),
  );

  router.add(
    "POST",
    "/api/waitlist/:id/leave",
    async ({
      req,
      params,
    }) => ({
      body: await waitlistService.leave(
        (
          await attendeeOnly(
            req,
          )
        )
          .id,
        params.id,
      ),
    }),
  );
}
