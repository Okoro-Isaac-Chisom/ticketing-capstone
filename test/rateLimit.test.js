import {
  describe,
  test,
} from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { createApp } from "../src/http/app.js";
import { createMemoryRepository } from "../src/repositories/memory.js";
import { createMockPaymentGateway } from "../src/lib/mockPaymentGateway.js";

import { TEST_SECRET } from "./helpers.js";

const PUBLIC_DIR =
  fileURLToPath(
    new URL(
      "../public/",
      import.meta
        .url,
    ),
  );

describe("Build 9: rate limiting", () => {
  test("too many API requests receive HTTP 429 RATE_LIMITED", async () => {
    const server =
      createApp(
        {
          publicDir:
            PUBLIC_DIR,
          repo: createMemoryRepository(),
          tokenSecret:
            TEST_SECRET,
          gateway:
            createMockPaymentGateway(),
          logger:
            {
              error() {},
            },
          rateLimit:
            {
              max: 1,
            },
        },
      );

    try {
      await new Promise(
        (
          resolve,
        ) => {
          server.listen(
            0,
            resolve,
          );
        },
      );

      const base = `http://127.0.0.1:${server.address().port}`;

      // First API request should be allowed.
      const firstResponse =
        await fetch(
          `${base}/api/events`,
        );

      assert.equal(
        firstResponse.status,
        200,
      );

      // Second request to the same API path should be blocked.
      const secondResponse =
        await fetch(
          `${base}/api/events`,
        );

      assert.equal(
        secondResponse.status,
        429,
      );

      const result =
        await secondResponse.json();

      assert.equal(
        result
          .error
          .code,
        "RATE_LIMITED",
      );
    } finally {
      if (
        server.listening
      ) {
        await new Promise(
          (
            resolve,
            reject,
          ) => {
            server.close(
              (
                error,
              ) => {
                if (
                  error
                ) {
                  reject(
                    error,
                  );
                } else {
                  resolve();
                }
              },
            );
          },
        );
      }
    }
  });
});
