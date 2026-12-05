import { test } from "node:test";
import assert from "node:assert/strict";

import {
  signTicket,
  verifyTicket,
} from "../src/lib/ticketToken.js";

const SECRET =
  "build-9-test-secret-that-is-at-least-32-characters";

const claims =
  {
    ticketId:
      "ticket-123",
    bookingReference:
      "BOOK-123",
  };

test("a correctly signed ticket returns its original claims", () => {
  const token =
    signTicket(
      claims,
      {
        secret:
          SECRET,
      },
    );

  const result =
    verifyTicket(
      token,
      {
        secret:
          SECRET,
      },
    );

  assert.deepEqual(
    result,
    {
      ...claims,
      type: "event-ticket",
    },
  );
});

test("an edited ticket payload is rejected", () => {
  const token =
    signTicket(
      claims,
      {
        secret:
          SECRET,
      },
    );

  const parts =
    token.split(
      ".",
    );

  parts[1] =
    Buffer.from(
      JSON.stringify(
        {
          ticketId:
            "forged-ticket",
          bookingReference:
            "BOOK-123",
          type: "event-ticket",
        },
      ),
    ).toString(
      "base64url",
    );

  assert.throws(
    () =>
      verifyTicket(
        parts.join(
          ".",
        ),
        {
          secret:
            SECRET,
        },
      ),
    {
      code: "INVALID_TICKET",
    },
  );
});

test("a ticket signed with another secret is rejected", () => {
  const token =
    signTicket(
      claims,
      {
        secret:
          SECRET,
      },
    );

  assert.throws(
    () =>
      verifyTicket(
        token,
        {
          secret:
            "another-secret-that-is-at-least-32-characters",
        },
      ),
    {
      code: "INVALID_TICKET",
    },
  );
});

test("a damaged signature is rejected", () => {
  const token =
    signTicket(
      claims,
      {
        secret:
          SECRET,
      },
    );

  const damaged = `${token.slice(0, -1)}x`;

  assert.throws(
    () =>
      verifyTicket(
        damaged,
        {
          secret:
            SECRET,
        },
      ),
    {
      code: "INVALID_TICKET",
    },
  );
});

test("malformed QR tokens are rejected without crashing", () => {
  for (const token of [
    "",
    "hello",
    "one.two",
    "one.two.three",
    null,
    undefined,
    123,
  ]) {
    assert.throws(
      () =>
        verifyTicket(
          token,
          {
            secret:
              SECRET,
          },
        ),
      {
        code: "INVALID_TICKET",
      },
    );
  }
});

test("a missing or short signing secret is rejected", () => {
  assert.throws(
    () =>
      signTicket(
        claims,
        {
          secret:
            "short",
        },
      ),
    TypeError,
  );

  assert.throws(
    () =>
      verifyTicket(
        "anything",
        {
          secret:
            "short",
        },
      ),
    TypeError,
  );
});
