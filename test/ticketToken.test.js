import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { signTicket, verifyTicket } from '../src/lib/ticketToken.js';
import { signToken, verifyToken } from '../src/lib/token.js';
import { codeOf } from './helpers.js';

const SECRET = 'ticket-secret-ticket-secret-ticket-0001';
const OTHER = 'a-completely-different-secret-value-0002';
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const make = (reference = 'ABC234', issuedAt = 1_790_000_000_000) => signTicket({ reference, issuedAt }, { secret: SECRET });

describe('ticket codes', () => {
  test('a code round-trips: reference and time come back', () => {
    assert.deepEqual(verifyTicket(make(), { secret: SECRET }), { reference: 'ABC234', issuedAt: 1_790_000_000_000 });
  });
  test('the same booking always gets the same code (so the QR does not change between page loads)', () => {
    assert.equal(make(), make());
    assert.notEqual(make('ABC234'), make('XYZ789'));
  });
  test('the code has the expected shape and is short enough for a small QR', () => {
    const code = make();
    assert.match(code, /^TK1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    assert.ok(code.length < 120);
  });
  test('the code holds NO personal data: only a reference and a time', () => {
    const payload = JSON.parse(Buffer.from(make().split('.')[1], 'base64url').toString());
    assert.deepEqual(Object.keys(payload).sort(), ['r', 't']);
    assert.equal(typeof payload.r, 'string');
  });
  test('whitespace around a pasted code is ignored', () => {
    assert.equal(verifyTicket(`  \n${make()}\r\n `, { secret: SECRET }).reference, 'ABC234');
  });
});

describe('forged and broken codes are INVALID_TICKET', () => {
  const invalid = (code, secret = SECRET) => codeOf(() => verifyTicket(code, { secret }));

  test('an EDITED payload (someone changes the reference) fails the signature', () => {
    const [prefix, , signature] = make('ABC234').split('.');
    const forged = b64({ r: 'XYZ789', t: 1_790_000_000_000 });
    assert.equal(invalid(`${prefix}.${forged}.${signature}`), 'INVALID_TICKET');
  });
  test('an edited signature, or a truncated one, fails', () => {
    const code = make();
    assert.equal(invalid(code.slice(0, -1) + (code.endsWith('A') ? 'B' : 'A')), 'INVALID_TICKET');
    assert.equal(invalid(code.slice(0, -5)), 'INVALID_TICKET');
    assert.equal(invalid(`${code}A`), 'INVALID_TICKET');
  });
  test('a code signed with ANOTHER secret fails', () => {
    assert.equal(invalid(make(), OTHER), 'INVALID_TICKET');
    assert.equal(invalid(signTicket({ reference: 'ABC234', issuedAt: 1 }, { secret: OTHER })), 'INVALID_TICKET');
  });
  test('a wrong or missing version prefix fails, even with a correct signature', () => {
    const payload = b64({ r: 'ABC234', t: 1 });
    for (const prefix of ['TK2', 'tk1', 'JWT', '']) {
      const signature = createHmac('sha256', SECRET).update(`${prefix}.${payload}`).digest('base64url');
      assert.equal(invalid(`${prefix}.${payload}.${signature}`), 'INVALID_TICKET', prefix);
    }
  });
  test('a correctly signed payload with the wrong shape fails', () => {
    for (const claims of [{ r: 'abc', t: 1 }, { r: 'ABC234' }, { t: 1 }, { r: 12345, t: 1 }, { r: 'ABC234', t: 'now' }, { r: 'ABC 234', t: 1 }, { r: '<script>', t: 1 }, []]) {
      const payload = b64(claims);
      const signature = createHmac('sha256', SECRET).update(`TK1.${payload}`).digest('base64url');
      assert.equal(invalid(`TK1.${payload}.${signature}`), 'INVALID_TICKET', JSON.stringify(claims));
    }
  });
  test('garbage of every kind is INVALID_TICKET and never crashes', () => {
    for (const junk of ['', ' ', 'hello', 'TK1', 'TK1.', 'TK1..', 'TK1.a.b', 'TK1.a.b.c', '....', 'x'.repeat(5000), null, undefined, 42, {}, [], true]) {
      assert.equal(invalid(junk), 'INVALID_TICKET', String(junk).slice(0, 15));
    }
  });
  test('a missing or tiny secret is a programming error, not a quiet pass', () => {
    assert.throws(() => signTicket({ reference: 'ABC234', issuedAt: 1 }, { secret: '' }), TypeError);
    assert.throws(() => verifyTicket(make(), { secret: 'short' }), TypeError);
  });
});

describe('login tokens and ticket codes cannot stand in for each other', () => {
  test('a LOGIN token is not a valid ticket, even when signed with the ticket secret', () => {
    const login = signToken({ sub: 'u1', role: 'staff' }, { secret: SECRET, ttlSeconds: 60 });
    assert.equal(codeOf(() => verifyTicket(login, { secret: SECRET })), 'INVALID_TICKET');
    assert.equal(codeOf(() => verifyTicket(signToken({ sub: 'u1', role: 'staff' }, { secret: OTHER, ttlSeconds: 60 }), { secret: SECRET })), 'INVALID_TICKET');
  });
  test('a ticket code is not a valid login token', () => {
    assert.equal(codeOf(() => verifyToken(make(), { secret: SECRET })), 'UNAUTHENTICATED');
    assert.equal(codeOf(() => verifyToken(make(), { secret: OTHER })), 'UNAUTHENTICATED');
  });
});
