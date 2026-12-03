import { test } from "node:test";
import assert from "node:assert/strict";
import { createMockPaymentGateway } from "../src/lib/mockPaymentGateway.js";

test("refund: a charged booking can be refunded and gets a refund id", async () => {
  const gateway =
    createMockPaymentGateway();
  const charge =
    await gateway.charge(
      {
        amountCents: 5000,
        reference:
          "ABC123",
      },
    );
  const refund =
    await gateway.refund(
      {
        chargeId:
          charge.chargeId,
        amountCents: 2500,
        reference:
          "ABC123",
      },
    );
  assert.equal(
    refund.ok,
    true,
  );
  assert.match(
    refund.refundId,
    /^re_/,
  );
  assert.equal(
    refund.reference,
    "ABC123",
  );
});

test("refund: the provider can be told to fail, and it says why", async () => {
  const gateway =
    createMockPaymentGateway();
  const refund =
    await gateway.refund(
      {
        chargeId:
          "ch_x",
        amountCents: 100,
        reference:
          "ABC123",
        fail: true,
      },
    );
  assert.equal(
    refund.ok,
    false,
  );
  assert.ok(
    refund
      .reason
      .length >
      0,
  );
});

test("refund: only whole, non-negative cents are accepted", async () => {
  const gateway =
    createMockPaymentGateway();
  for (const amountCents of [
    10.5,
    -1,
    "100",
    undefined,
  ]) {
    await assert.rejects(
      gateway.refund(
        {
          chargeId:
            "ch_x",
          amountCents,
          reference:
            "ABC123",
        },
      ),
      {
        code: "VALIDATION",
      },
    );
  }
});

test("refund: a charge id is required", async () => {
  const gateway =
    createMockPaymentGateway();
  await assert.rejects(
    gateway.refund(
      {
        chargeId:
          "",
        amountCents: 100,
        reference:
          "ABC123",
      },
    ),
    {
      code: "VALIDATION",
    },
  );
});
