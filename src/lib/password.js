import { scrypt as scryptCallback, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

// Passwords are never stored. We store a HASH: the result of a deliberately slow,
// one-way function (scrypt). Each password gets its own random SALT, so two people
// with the same password get different hashes and precomputed tables are useless.
const scrypt = promisify(scryptCallback);
const COST = { N: 16384, r: 8, p: 1 }; // how slow/memory-hungry each guess is for an attacker
const KEY_LENGTH = 64;
const SALT_LENGTH = 16;

// Stored form: scrypt$N$r$p$salt$hash  (the settings travel with the hash, so they can change later)
export async function hashPassword(password) {
  if (typeof password !== 'string' || password === '') throw new TypeError('password must be a non-empty string');
  const salt = randomBytes(SALT_LENGTH);
  const key = await scrypt(password, salt, KEY_LENGTH, COST);
  return ['scrypt', COST.N, COST.r, COST.p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

// true only if `password` produces the stored hash. Never throws: anything odd is just "no".
export async function verifyPassword(password, stored) {
  try {
    if (typeof password !== 'string' || typeof stored !== 'string') return false;
    const [scheme, n, r, p, salt, hash] = stored.split('$');
    if (scheme !== 'scrypt' || hash === undefined) return false;
    const expected = Buffer.from(hash, 'base64url');
    const actual = await scrypt(password, Buffer.from(salt, 'base64url'), expected.length, { N: Number(n), r: Number(r), p: Number(p) });
    // Constant-time comparison: it takes the same time wherever the first difference is,
    // so an attacker cannot learn the hash one character at a time from response times.
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

// Used when the email is unknown: we still do the slow work, so "no such email" and
// "wrong password" take about the same time and cannot be told apart by timing.
let decoyHash;
export async function verifyAgainstDecoy(password) {
  decoyHash ??= await hashPassword('decoy-password-never-used');
  await verifyPassword(password, decoyHash);
  return false;
}
