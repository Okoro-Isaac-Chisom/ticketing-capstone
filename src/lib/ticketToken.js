import {
  createHmac,
  timingSafeEqual,
} from "node:crypto";
import { DomainError } from "../domain/errors.js";

const encode =
  (
    value,
  ) =>
    Buffer.from(
      JSON.stringify(
        value,
      ),
    ).toString(
      "base64url",
    );

const sign =
  (
    data,
    secret,
  ) =>
    createHmac(
      "sha256",
      secret,
    )
      .update(
        data,
      )
      .digest(
        "base64url",
      );

const HEADER =
  encode(
    {
      alg: "HS256",
      typ: "TICKET",
    },
  );

function requireSecret(
  secret,
) {
  if (
    typeof secret !==
      "string" ||
    secret.length <
      32
  ) {
    throw new TypeError(
      "Ticket signing secret must be at least 32 characters",
    );
  }
}

export function signTicket(
  {
    ticketId,
    bookingReference,
  },
  {
    secret,
  },
) {
  requireSecret(
    secret,
  );

  if (
    typeof ticketId !==
      "string" ||
    typeof bookingReference !==
      "string"
  ) {
    throw new TypeError(
      "Ticket ID and booking reference are required",
    );
  }

  const payload =
    encode(
      {
        ticketId,
        bookingReference,
        type: "event-ticket",
      },
    );

  const unsigned = `${HEADER}.${payload}`;
  const signature =
    sign(
      unsigned,
      secret,
    );

  return `${unsigned}.${signature}`;
}

export function verifyTicket(
  token,
  {
    secret,
  },
) {
  requireSecret(
    secret,
  );

  const fail =
    () =>
      new DomainError(
        "INVALID_TICKET",
        "This ticket is invalid or its QR code has been altered",
      );

  if (
    typeof token !==
      "string" ||
    token.length >
      2048
  ) {
    throw fail();
  }

  const parts =
    token.split(
      ".",
    );

  if (
    parts.length !==
    3
  ) {
    throw fail();
  }

  const [
    header,
    payload,
    signature,
  ] =
    parts;

  if (
    header !==
    HEADER
  ) {
    throw fail();
  }

  const expected =
    Buffer.from(
      sign(
        `${header}.${payload}`,
        secret,
      ),
    );

  const supplied =
    Buffer.from(
      signature,
    );

  if (
    expected.length !==
      supplied.length ||
    !timingSafeEqual(
      expected,
      supplied,
    )
  ) {
    throw fail();
  }

  let claims;

  try {
    claims =
      JSON.parse(
        Buffer.from(
          payload,
          "base64url",
        ).toString(
          "utf8",
        ),
      );
  } catch {
    throw fail();
  }

  if (
    !claims ||
    claims.type !==
      "event-ticket" ||
    typeof claims.ticketId !==
      "string" ||
    typeof claims.bookingReference !==
      "string"
  ) {
    throw fail();
  }

  return claims;
}
