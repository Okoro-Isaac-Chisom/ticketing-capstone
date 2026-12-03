import { DomainError } from '../domain/errors.js';

// Route handlers only translate HTTP <-> service calls, and run the guards.
// Business rules live in src/domain and src/services.

// A body must be a JSON object (not an array, string or number).
// A missing body counts as {} so the service can report what is missing.
function asObject(body) {
  if (body === undefined) return {};
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new DomainError('VALIDATION', 'Request body must be a JSON object');
  }
  return body;
}

// Turn ?q=&city=&from=&to=&maxPriceCents=&onlyAvailable=&sort= into search criteria.
// Query values are always text, so numbers and booleans are converted here.
function criteriaFromQuery(query) {
  const criteria = {};
  for (const key of ['q', 'city', 'from', 'to']) {
    if (query.has(key)) criteria[key] = query.get(key);
  }
  if (query.has('maxPriceCents')) criteria.maxPriceCents = Number(query.get('maxPriceCents')); // "12.5" or "abc" fail validation later
  if (query.has('onlyAvailable')) {
    const v = query.get('onlyAvailable');
    if (v !== 'true' && v !== 'false') throw new DomainError('VALIDATION', 'onlyAvailable must be true or false');
    criteria.onlyAvailable = v === 'true';
  }
  return { criteria, sortBy: query.get('sort') ?? 'date' };
}

export function registerRoutes(
  router,
  services,
) {
  router.add(
    "GET",
    "/health",
    () => ({
      status: 200,
      body: {
        status:
          "ok",
      },
    }),
  );
  if (
    !services
  )
    return; // Build 3 tests register only /health

  const {
    eventService,
    bookingService,
    waitlistService,
    authService,
    guards,
  } =
    services;
  const {
    requireUser,
    optionalUser,
    requireRole,
  } =
    guards;

  // The two common checks, in one place so no route can forget one:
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

  // ----- accounts -----
  router.add(
    "POST",
    "/api/auth/signup",
    async ({
      body,
    }) => ({
      status: 201,
      body: await authService.signup(
        asObject(
          body,
        ),
      ),
    }),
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

  // ----- events (organizers) -----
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

  // ----- events (public) -----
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
      // Reading is public, but a draft is shown only to its organizer.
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

  // ----- bookings (attendees, and only their OWN) -----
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

  // ----- waitlist (attendees, and only their OWN entries) -----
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
