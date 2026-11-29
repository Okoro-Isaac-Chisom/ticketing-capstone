import { createHmac, timingSafeEqual } from 'node:crypto';
import { DomainError } from '../domain/errors.js';

// A signed token (HS256, the same format as a JWT): header.payload.signature
// The payload is readable by anyone, but it cannot be CHANGED without the secret,
// because the signature is a keyed hash (HMAC) of header + payload.
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const HEADER = encode({ alg: 'HS256', typ: 'JWT' });

const sign = (data, secret) => createHmac('sha256', secret).update(data).digest('base64url');

function requireSecret(secret) {
  if (typeof secret !== 'string' || secret.length < 16) throw new TypeError('token secret is missing or too short');
}

// Create a token that expires `ttlSeconds` from now. `now` can be replaced in tests.
export function signToken({ sub, role }, { secret, ttlSeconds, now = Date.now }) {
  requireSecret(secret);
  const issuedAt = Math.floor(now() / 1000);
  const payload = encode({ sub, role, iat: issuedAt, exp: issuedAt + ttlSeconds });
  return `${HEADER}.${payload}.${sign(`${HEADER}.${payload}`, secret)}`;
}

// Returns the payload, or throws UNAUTHENTICATED. Every failure gives the SAME error,
// so a caller learns nothing about WHY it failed.
export function verifyToken(token, { secret, now = Date.now }) {
  requireSecret(secret);
  const fail = () => new DomainError('UNAUTHENTICATED', 'Your session is not valid. Please log in again.');

  if (typeof token !== 'string' || token.length > 2048) throw fail();
  const parts = token.split('.');
  if (parts.length !== 3) throw fail();
  const [header, payload, signature] = parts;

  let decodedHeader;
  try {
    decodedHeader = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
  } catch {
    throw fail();
  }
  // Only HS256 is accepted. This blocks the classic attack where a forged token says
  // {"alg":"none"} (no signature needed) or switches to a different algorithm.
  if (!decodedHeader || decodedHeader.alg !== 'HS256') throw fail();

  const expected = Buffer.from(sign(`${header}.${payload}`, secret));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw fail(); // edited or wrong secret

  let claims;
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw fail();
  }
  if (!claims || typeof claims.sub !== 'string' || !Number.isFinite(claims.exp)) throw fail();
  if (claims.exp <= Math.floor(now() / 1000)) throw fail(); // expired
  return claims;
}
