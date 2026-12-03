import { newId } from "../domain/ids.js";
import {
  requireText,
  requireWholeNumber,
} from "../domain/validation.js";

// A fake payment provider. No real money moves, and it NEVER sees a card
// number: the caller only says whether this mock charge should succeed or decline.
export function createMockPaymentGateway() {
  return {
    // Resolves to { ok: true, chargeId } or { ok: false, reason }.
    async charge({
      amountCents,
      reference,
      decline = false,
    }) {
      requireWholeNumber(
        amountCents,
        "amountCents",
        0,
      ); // money is whole cents
      await Promise.resolve(); // real gateways are asynchronous; keep the same shape
      if (
        decline
      )
        return {
          ok: false,
          reason:
            "The mock card was declined",
        };
      return {
        ok: true,
        chargeId: `ch_${newId()}`,
        reference,
      };
    },

    // Send money back for an earlier charge. Resolves to { ok: true, refundId } or { ok: false, reason }.
    // fail: true lets a test pretend the payment provider is down, so we can check
    // that a failed refund leaves the booking paid and the seats taken.
    async refund({
      chargeId,
      amountCents,
      reference,
      fail = false,
    }) {
      requireText(
        chargeId,
        "chargeId",
      );
      requireWholeNumber(
        amountCents,
        "amountCents",
        0,
      ); // whole cents again
      await Promise.resolve();
      if (
        fail
      )
        return {
          ok: false,
          reason:
            "The mock payment provider could not process the refund",
        };
      return {
        ok: true,
        refundId: `re_${newId()}`,
        reference,
      };
    },
  };
}
