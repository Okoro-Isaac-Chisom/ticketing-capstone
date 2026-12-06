import { createHmac, timingSafeEqual } from 'node:crypto';
import { DomainError } from '../domain/errors.js';

// The code inside a ticket's QR image:   TK1.<payload>.<signature>
//   payload   = base64url of {"r": booking reference, "t": time issued}   <- NO name, NO email
//   signature = HMAC-SHA256 of "TK1.<payload>", keyed with the TICKET secret
//
// Anyone can READ the payload, but nobody can make or change a code without the secret. A made-up
// or edited code fails the signature check. Whether a valid code may still be used (already
// scanned? cancelled?) is decided from the DATABASE, not from the code.
//
// This secret is DIFFERENT from the one that signs login tokens, so a login token can never pass
// as a ticket and a ticket can never pass as a login.
const PREFIX = 'TK1';
const MAX_LENGTH = 300;

const sign = (data, secret) => createHmac('sha256', secret).update(data).digest('base64url');

function requireSecret(secret) {
  if (typeof secret !== 'string' || secret.length < 32) throw new TypeError('the ticket secret is missing or too short');
}

export function signTicket({ reference, issuedAt }, { secret }) {
  requireSecret(secret);
  const payload = Buffer.from(JSON.stringify({ r: reference, t: issuedAt })).toString('base64url');
  return `${PREFIX}.${payload}.${sign(`${PREFIX}.${payload}`, secret)}`;
}

// Returns { reference, issuedAt } or throws INVALID_TICKET. Every failure gives the SAME error.
export function verifyTicket(code, { secret }) {
  requireSecret(secret);
  const fail = () => new DomainError('INVALID_TICKET', 'This ticket code is not valid');

  if (typeof code !== 'string') throw fail();
  const text = code.trim(); // a pasted code often has a stray space or newline
  if (text.length === 0 || text.length > MAX_LENGTH) throw fail();
  const parts = text.split('.');
  if (parts.length !== 3 || parts[0] !== PREFIX) throw fail();
  const [, payload, signature] = parts;

  // Constant-time comparison, so response times reveal nothing about the correct signature.
  const expected = Buffer.from(sign(`${PREFIX}.${payload}`, secret));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw fail();

  let claims;
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw fail();
  }
  if (!claims || typeof claims.r !== 'string' || !/^[A-Z0-9]{4,12}$/.test(claims.r) || !Number.isFinite(claims.t)) throw fail();
  return { reference: claims.r, issuedAt: claims.t };
}
