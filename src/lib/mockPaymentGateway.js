import { newId } from '../domain/ids.js';
import { requireWholeNumber } from '../domain/validation.js';

// A fake payment provider. No real money moves, and it NEVER sees a card
// number: the caller only says whether this mock charge should succeed or decline.
export function createMockPaymentGateway() {
  return {
    // Resolves to { ok: true, chargeId } or { ok: false, reason }.
    async charge({ amountCents, reference, decline = false }) {
      requireWholeNumber(amountCents, 'amountCents', 0); // money is whole cents
      await Promise.resolve(); // real gateways are asynchronous; keep the same shape
      if (decline) return { ok: false, reason: 'The mock card was declined' };
      return { ok: true, chargeId: `ch_${newId()}`, reference };
    },

    // Give money back for an earlier charge. Never more than whole cents, and never zero
    // (a 0% refund simply does not call the gateway).
    async refund({ chargeId, amountCents, reference }) {
      if (typeof chargeId !== 'string' || chargeId === '') throw new TypeError('refund needs the chargeId of the original payment');
      requireWholeNumber(amountCents, 'amountCents', 1);
      await Promise.resolve();
      return { ok: true, refundId: `re_${newId()}`, reference };
    },
  };
}
