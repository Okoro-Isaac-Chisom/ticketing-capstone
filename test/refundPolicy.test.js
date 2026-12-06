import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { calculateRefund } from '../src/domain/refundPolicy.js';
import { createFakeClock } from '../src/lib/clock.js';
import { codeOf } from './helpers.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const START = Date.parse('2027-03-20T17:00:00Z');
const refundAt = (msBeforeStart, amountCents = 10_000) => calculateRefund({ amountCents, startsAt: START, now: START - msBeforeStart });

describe('refund policy boundaries (S09)', () => {
  test('10 days before: 100%', () => assert.deepEqual(refundAt(10 * DAY), { percent: 100, refundCents: 10_000 }));
  test('EXACTLY 7 days before: 100% (the boundary belongs to the better tier)', () => assert.equal(refundAt(7 * DAY).percent, 100));
  test('7 days minus 1 millisecond: 50%', () => assert.equal(refundAt(7 * DAY - 1).percent, 50));
  test('6 days 23 hours before: 50%', () => assert.deepEqual(refundAt(6 * DAY + 23 * HOUR), { percent: 50, refundCents: 5_000 }));
  test('3 days before: 50%', () => assert.equal(refundAt(3 * DAY).percent, 50));
  test('EXACTLY 2 days before: 50%', () => assert.equal(refundAt(2 * DAY).percent, 50));
  test('2 days minus 1 millisecond: 0%', () => assert.equal(refundAt(2 * DAY - 1).percent, 0));
  test('1 day 23 hours before: 0%', () => assert.deepEqual(refundAt(DAY + 23 * HOUR), { percent: 0, refundCents: 0 }));
  test('1 day before: 0% (nothing is refunded)', () => assert.deepEqual(refundAt(DAY), { percent: 0, refundCents: 0 }));
  test('1 millisecond before the start: still allowed, 0%', () => assert.deepEqual(refundAt(1), { percent: 0, refundCents: 0 }));
});

describe('an event that has started (EVENT_STARTED)', () => {
  test('exactly at the start time', () => assert.equal(codeOf(() => refundAt(0)), 'EVENT_STARTED'));
  test('after the start time', () => assert.equal(codeOf(() => refundAt(-HOUR)), 'EVENT_STARTED'));
  test('long after the event', () => assert.equal(codeOf(() => refundAt(-400 * DAY)), 'EVENT_STARTED'));
});

describe('rounding and money', () => {
  test('50% of an odd amount rounds DOWN to whole cents (never refund more than the rule says)', () => {
    assert.equal(refundAt(3 * DAY, 999).refundCents, 499);
    assert.equal(refundAt(3 * DAY, 1).refundCents, 0);
    assert.equal(refundAt(3 * DAY, 3).refundCents, 1);
  });
  test('a free booking (0 cents) refunds 0', () => assert.deepEqual(refundAt(10 * DAY, 0), { percent: 100, refundCents: 0 }));
  test('large amounts stay exact', () => assert.equal(refundAt(10 * DAY, 9_007_199_254_740).refundCents, 9_007_199_254_740));
  test('the refund is never more than was paid', () => {
    for (const amount of [0, 1, 7, 99, 100, 101, 12_345, 5_000_000]) {
      for (const before of [10 * DAY, 3 * DAY, DAY]) assert.ok(refundAt(before, amount).refundCents <= amount);
    }
  });
});

describe('bad input is VALIDATION', () => {
  test('amount must be whole, non-negative cents', () => {
    for (const bad of [12.5, -1, '100', NaN, null, undefined]) {
      assert.equal(codeOf(() => calculateRefund({ amountCents: bad, startsAt: START, now: START - 10 * DAY })), 'VALIDATION', String(bad));
    }
  });
  test('times must be real', () => {
    assert.equal(codeOf(() => calculateRefund({ amountCents: 1, startsAt: 'soon', now: 0 })), 'VALIDATION');
    assert.equal(codeOf(() => calculateRefund({ amountCents: 1, startsAt: START, now: 'now' })), 'VALIDATION');
  });
  test('ISO strings work as well as numbers, and the function changes nothing', () => {
    const input = { amountCents: 100, startsAt: '2027-03-20T17:00:00Z', now: '2027-03-01T00:00:00Z' };
    const copy = { ...input };
    assert.equal(calculateRefund(input).percent, 100);
    assert.deepEqual(input, copy);
  });
});

test('the fake clock only moves when told to', () => {
  const clock = createFakeClock(1000);
  assert.equal(clock.now(), 1000);
  assert.equal(clock.now(), 1000);
  assert.equal(clock.advance(500), 1500);
  assert.equal(clock.set(42), 42);
  assert.equal(clock.now(), 42);
});
