import http from "node:http";
import {
  readFile,
  realpath,
  stat,
} from "node:fs/promises";
import path from "node:path";

import { DomainError } from "../domain/errors.js";
import { HttpError } from "./httpError.js";
import { createRouter } from "./router.js";
import { registerRoutes } from "./routes.js";

import { createMemoryRepository } from "../repositories/memory.js";
import { createMockPaymentGateway } from "../lib/mockPaymentGateway.js";

import { createEventService } from "../services/eventService.js";
import { createBookingService } from "../services/bookingService.js";
import { createWaitlistService } from "../services/waitlistService.js";
import { createAuthService } from "../services/authService.js";
import { createTicketService } from "../services/ticketService.js";

import { createGuards } from "./guards.js";

const MAX_BODY_BYTES = 1_000_000;

// Rate-limit configuration.
// These limits are per IP address and stored in memory.
const DEFAULT_RATE_LIMIT =
  {
    windowMs:
      15 *
      60 *
      1000,
    max: 1000,
    authMax: 60,
    checkInMax: 120,
  };

// HTTP status codes for domain errors.
const STATUS_BY_CODE =
  {
    VALIDATION: 400,
    INVALID_TICKET: 400,

    UNAUTHENTICATED: 401,
    INVALID_CREDENTIALS: 401,

    FORBIDDEN: 403,

    NOT_FOUND: 404,

    EMAIL_TAKEN: 409,
    SOLD_OUT: 409,
    INVALID_STATE: 409,
    INVALID_TRANSITION: 409,
    ALREADY_CANCELLED: 409,
    ALREADY_ON_WAITLIST: 409,
    ALREADY_CHECKED_IN: 409,

    PAYMENT_DECLINED: 402,
    REFUND_FAILED: 502,
  };

// File types served by the static-file server.
const MIME_TYPES =
  {
    ".html":
      "text/html; charset=utf-8",
    ".css":
      "text/css; charset=utf-8",
    ".js":
      "text/javascript; charset=utf-8",
    ".json":
      "application/json; charset=utf-8",
    ".svg":
      "image/svg+xml",
    ".png":
      "image/png",
    ".ico":
      "image/x-icon",
  };

// Security headers applied to API and static responses.
function applySecurityHeaders(
  res,
) {
  res.setHeader(
    "X-Content-Type-Options",
    "nosniff",
  );

  res.setHeader(
    "X-Frame-Options",
    "DENY",
  );

  res.setHeader(
    "Referrer-Policy",
    "strict-origin-when-cross-origin",
  );

  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=()",
  );

  res.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join(
      "; ",
    ),
  );

  res.setHeader(
    "Cross-Origin-Resource-Policy",
    "same-origin",
  );
}

// Creates a small in-memory rate limiter.
function createRateLimiter({
  windowMs,
  max,
  authMax,
  checkInMax,
  now,
}) {
  const buckets =
    new Map();

  function getLimit(
    pathname,
  ) {
    if (
      pathname ===
        "/api/auth/login" ||
      pathname ===
        "/api/auth/signup"
    ) {
      return authMax;
    }

    if (
      pathname ===
      "/api/staff/check-in"
    ) {
      return checkInMax;
    }

    return max;
  }

  return function checkRateLimit(
    req,
    pathname,
  ) {
    if (
      !pathname.startsWith(
        "/api/",
      )
    ) {
      return;
    }

    const address =
      req
        .socket
        .remoteAddress ??
      "unknown";
    const limit =
      getLimit(
        pathname,
      );
    const currentTime =
      now();

    const key = `${address}:${pathname}`;

    let bucket =
      buckets.get(
        key,
      );

    if (
      !bucket ||
      currentTime >=
        bucket.resetAt
    ) {
      bucket =
        {
          count: 0,
          resetAt:
            currentTime +
            windowMs,
        };

      buckets.set(
        key,
        bucket,
      );
    }

    // Remove expired buckets occasionally.
    if (
      buckets.size >
      1000
    ) {
      for (const [
        bucketKey,
        value,
      ] of buckets) {
        if (
          currentTime >=
          value.resetAt
        ) {
          buckets.delete(
            bucketKey,
          );
        }
      }
    }

    bucket.count += 1;

    if (
      bucket.count >
      limit
    ) {
      throw new HttpError(
        429,
        "RATE_LIMITED",
        "Too many requests. Please try again later.",
      );
    }
  };
}

// Builds the server but does NOT start listening.
// Tests can choose their own port and repository.
export function createApp({
  publicDir,
  repo = createMemoryRepository(),
  gateway = createMockPaymentGateway(),
  tokenSecret,
  now = Date.now,
  router = buildRouter(
    {
      repo,
      gateway,
      tokenSecret,
      now,
    },
  ),
  logger = console,
  rateLimit = {},
} = {}) {
  const root =
    path.resolve(
      publicDir,
    );

  const limiter =
    createRateLimiter(
      {
        ...DEFAULT_RATE_LIMIT,
        ...rateLimit,
        now,
      },
    );

  const server =
    http.createServer(
      async (
        req,
        res,
      ) => {
        applySecurityHeaders(
          res,
        );

        try {
          await handle(
            req,
            res,
          );
        } catch (err) {
          sendError(
            res,
            err,
            logger,
          );
        }
      },
    );

  async function handle(
    req,
    res,
  ) {
    const url =
      new URL(
        req.url,
        "http://localhost",
      );

    // Check request limits before processing API routes.
    limiter(
      req,
      url.pathname,
    );

    const route =
      router.match(
        req.method,
        url.pathname,
      );

    if (
      route
    ) {
      const body =
        await readJsonBody(
          req,
        );

      const result =
        await route.handler(
          {
            req,
            params:
              route.params,
            query:
              url.searchParams,
            body,
          },
        );

      return sendJson(
        res,
        result.status ??
          200,
        result.body,
      );
    }

    // Unknown API routes return JSON 404.
    if (
      url.pathname ===
        "/api" ||
      url.pathname.startsWith(
        "/api/",
      )
    ) {
      throw new DomainError(
        "NOT_FOUND",
        "No such API route",
      );
    }

    if (
      req.method !==
        "GET" &&
      req.method !==
        "HEAD"
    ) {
      throw new DomainError(
        "NOT_FOUND",
        "Not found",
      );
    }

    return serveStatic(
      url.pathname,
      req,
      res,
    );
  }

  // Serve files from publicDir only.
  async function serveStatic(
    pathname,
    req,
    res,
  ) {
    let decoded;

    try {
      decoded =
        decodeURIComponent(
          pathname,
        );
    } catch {
      throw new HttpError(
        400,
        "BAD_REQUEST",
        "Malformed URL",
      );
    }

    if (
      decoded.includes(
        "\0",
      )
    ) {
      throw new HttpError(
        400,
        "BAD_REQUEST",
        "Malformed URL",
      );
    }

    // Block directory traversal.
    let file =
      path.resolve(
        root,
        `.${decoded}`,
      );

    if (
      file !==
        root &&
      !file.startsWith(
        root +
          path.sep,
      )
    ) {
      throw new DomainError(
        "NOT_FOUND",
        "Not found",
      );
    }

    try {
      if (
        (
          await stat(
            file,
          )
        ).isDirectory()
      ) {
        file =
          path.join(
            file,
            "index.html",
          );
      }

      // Resolve symlinks to prevent serving files outside publicDir.
      const real =
        await realpath(
          file,
        );
      const realRoot =
        await realpath(
          root,
        );

      if (
        real !==
          realRoot &&
        !real.startsWith(
          realRoot +
            path.sep,
        )
      ) {
        throw new Error(
          "File outside public directory",
        );
      }

      const data =
        await readFile(
          real,
        );

      res.writeHead(
        200,
        {
          "Content-Type":
            MIME_TYPES[
              path
                .extname(
                  real,
                )
                .toLowerCase()
            ] ??
            "application/octet-stream",
        },
      );

      res.end(
        req.method ===
          "HEAD"
          ? undefined
          : data,
      );
    } catch {
      throw new DomainError(
        "NOT_FOUND",
        "Not found",
      );
    }
  }

  return server;
}

// Build all services and register all routes.
function buildRouter({
  repo,
  gateway,
  tokenSecret,
  now,
}) {
  if (
    typeof tokenSecret !==
    "string"
  ) {
    throw new Error(
      "createApp needs a tokenSecret",
    );
  }

  const authService =
    createAuthService(
      {
        repo,
        tokenSecret,
        now,
      },
    );

  // Booking and waitlist services depend on each other.
  let bookingService;

  const waitlistService =
    createWaitlistService(
      {
        repo,
        now,
        expireOverdue:
          () =>
            bookingService.expireOverdue(),
      },
    );

  bookingService =
    createBookingService(
      {
        repo,
        gateway,
        now,
        onSeatsReleased:
          (
            tierId,
          ) =>
            waitlistService.promote(
              tierId,
            ),
      },
    );

  // Build 9: signed QR ticket service.
  const ticketService =
    createTicketService(
      {
        repo,
        tokenSecret,
        now,
      },
    );

  const router =
    createRouter();

  registerRoutes(
    router,
    {
      eventService:
        createEventService(
          {
            repo,
          },
        ),

      bookingService,

      waitlistService,

      authService,

      ticketService,

      guards:
        createGuards(
          {
            authService,
          },
        ),
    },
  );

  return router;
}

// Read and parse JSON request bodies.
async function readJsonBody(
  req,
) {
  if (
    req.method ===
      "GET" ||
    req.method ===
      "HEAD"
  ) {
    return undefined;
  }

  const chunks =
    [];
  let size = 0;

  for await (const chunk of req) {
    size +=
      chunk.length;

    if (
      size >
      MAX_BODY_BYTES
    ) {
      throw new HttpError(
        413,
        "PAYLOAD_TOO_LARGE",
        "Request body is too large",
      );
    }

    chunks.push(
      chunk,
    );
  }

  if (
    size ===
    0
  ) {
    return undefined;
  }

  try {
    return JSON.parse(
      Buffer.concat(
        chunks,
      ).toString(
        "utf8",
      ),
    );
  } catch {
    throw new HttpError(
      400,
      "BAD_JSON",
      "Request body is not valid JSON",
    );
  }
}

// Send JSON responses.
function sendJson(
  res,
  status,
  body,
) {
  res.writeHead(
    status,
    {
      "Content-Type":
        "application/json; charset=utf-8",

      ...(status ===
      401
        ? {
            "WWW-Authenticate":
              "Bearer",
          }
        : {}),
    },
  );

  res.end(
    JSON.stringify(
      body,
    ),
  );
}

// All errors use the same JSON response format.
// Internal errors are logged but never exposed to clients.
function sendError(
  res,
  err,
  logger,
) {
  let status = 500;
  let code =
    "INTERNAL";
  let message =
    "Something went wrong";

  if (
    err instanceof
    HttpError
  ) {
    ({
      status,
      code,
      message,
    } =
      err);
  } else if (
    err instanceof
    DomainError
  ) {
    status =
      STATUS_BY_CODE[
        err
          .code
      ] ??
      400;
    code =
      err.code;
    message =
      err.message;
  } else {
    logger.error(
      err,
    );
  }

  if (
    res.headersSent
  ) {
    return res.end();
  }

  sendJson(
    res,
    status,
    {
      error:
        {
          code,
          message,
        },
    },
  );
}
