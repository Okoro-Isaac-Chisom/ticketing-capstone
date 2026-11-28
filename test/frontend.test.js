import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatPrice, formatDate, checkQuantity, secondsLeft, formatCountdown } from '../public/js/format.js';
import * as api from '../public/js/api.js';
import { createApp } from '../src/http/app.js';
import { createMemoryRepository } from '../src/repositories/memory.js';

const publicDir = fileURLToPath(new URL('../public', import.meta.url));

// ---------- formatting (one function for money) ----------
describe('formatPrice', () => {
  test('whole cents become naira text', () => {
    assert.equal(formatPrice(250000), '₦2,500');
    assert.equal(formatPrice(100), '₦1');
    assert.equal(formatPrice(50), '₦0.50');
    assert.equal(formatPrice(123456789), '₦1,234,567.89');
    assert.equal(formatPrice(5), '₦0.05');
    assert.equal(formatPrice(0), 'Free');
  });
  test('anything that is not whole, non-negative cents is refused', () => {
    for (const bad of [12.5, -1, '100', NaN, null, undefined]) assert.throws(() => formatPrice(bad), TypeError, String(bad));
  });
});

test('formatDate shows Nigerian time (UTC+1)', () => {
  assert.equal(formatDate('2027-03-20T17:00:00Z'), '20 Mar 2027, 18:00');
});

describe('checkQuantity', () => {
  test('accepts 1 to 10 within the seats left', () => {
    assert.deepEqual(checkQuantity('2', 50), { ok: true, quantity: 2 });
    assert.deepEqual(checkQuantity(' 10 ', 50), { ok: true, quantity: 10 });
    assert.deepEqual(checkQuantity('1', 1), { ok: true, quantity: 1 });
  });
  test('refuses blank, fractions, zero, negatives, above 10 and above the seats left', () => {
    for (const [raw, seats, pattern] of [
      ['', 5, /how many/], ['   ', 5, /how many/], ['abc', 5, /whole number/], ['1.5', 5, /whole number/],
      ['0', 5, /at least 1/], ['-2', 5, /at least 1/], ['11', 50, /at most 10/], ['3', 2, /Only 2 tickets left/], ['2', 1, /Only 1 ticket left/],
    ]) {
      const r = checkQuantity(raw, seats);
      assert.equal(r.ok, false, `"${raw}" should be refused`);
      assert.match(r.message, pattern, `"${raw}"`);
    }
  });
});

test('countdown helpers', () => {
  assert.equal(formatCountdown(605), '10:05');
  assert.equal(formatCountdown(61), '01:01');
  assert.equal(formatCountdown(0), '00:00');
  assert.equal(formatCountdown(-5), '00:00');
  assert.equal(secondsLeft(10_000, 4_500), 6);   // rounds up so it never shows 00:00 early
  assert.equal(secondsLeft(10_000, 20_000), 0);  // never negative
});

// ---------- the mock API behaves like the real one ----------
describe('mock api', () => {
  let nowMs;
  beforeEach(() => { nowMs = Date.parse('2027-01-01T10:00:00Z'); api.resetMock({ delay: 0, now: () => nowMs }); });
  const code = async (promise) => { try { await promise; } catch (e) { return e.code; } return null; };

  test('lists events sorted by date, with ties broken by title', async () => {
    const { events } = await api.listEvents();
    const dates = events.map((e) => Date.parse(e.startsAt));
    assert.deepEqual(dates, [...dates].sort((a, b) => a - b));
    const sameTime = events.filter((e) => e.startsAt === '2027-03-20T17:00:00Z').map((e) => e.title);
    assert.deepEqual(sameTime, ['Lagos Comedy Night', 'Lagos Tech Meetup']);
  });

  test('search, city, price, date and availability filters', async () => {
    assert.deepEqual((await api.listEvents({ q: 'JAZZ' })).events.map((e) => e.id), ['ev-abuja-jazz']);
    assert.equal((await api.listEvents({ city: 'lagos' })).events.length, 3);
    assert.deepEqual((await api.listEvents({ maxPriceCents: 0 })).events.map((e) => e.id), ['ev-ibadan-expo']);
    assert.deepEqual((await api.listEvents({ from: '2027-03-27', to: '2027-03-27' })).events.map((e) => e.id), ['ev-abuja-jazz']);
    assert.ok(!(await api.listEvents({ onlyAvailable: true })).events.some((e) => e.id === 'ev-abuja-sold'));
  });

  test('bad input is a VALIDATION error', async () => {
    for (const bad of [{ maxPriceCents: 12.5 }, { sort: 'colour' }, { from: 'yesterday' }, { from: '2027-05-01', to: '2027-01-01' }]) {
      assert.equal(await code(api.listEvents(bad)), 'VALIDATION', JSON.stringify(bad));
    }
  });

  test('a sold-out tier cannot be booked; unknown ids are NOT_FOUND', async () => {
    assert.equal(await code(api.createBooking({ eventId: 'ev-lagos-tech', tierId: 't-lagos-vip', quantity: 1 })), 'SOLD_OUT');
    assert.equal(await code(api.createBooking({ eventId: 'nope', tierId: 'x', quantity: 1 })), 'NOT_FOUND');
    assert.equal(await code(api.createBooking({ eventId: 'ev-lagos-tech', tierId: 'x', quantity: 1 })), 'NOT_FOUND');
    for (const quantity of [0, 11, 1.5, '2']) {
      assert.equal(await code(api.createBooking({ eventId: 'ev-lagos-tech', tierId: 't-lagos-gen', quantity })), 'VALIDATION');
    }
  });

  test('booking takes seats, prices in whole cents, and starts pending with a hold', async () => {
    const b = await api.createBooking({ eventId: 'ev-lagos-tech', tierId: 't-lagos-gen', quantity: 2 });
    assert.equal(b.status, 'pending');
    assert.equal(b.totalCents, 1_000_000);
    assert.equal(Date.parse(b.expiresAt) - nowMs, api.HOLD_SECONDS * 1000);
    const { tiers } = await api.getEvent('ev-lagos-tech');
    assert.equal(tiers[0].seatsLeft, 58);
  });

  test('a declined card keeps the booking pending and a retry can succeed', async () => {
    const b = await api.createBooking({ eventId: 'ev-lagos-tech', tierId: 't-lagos-gen', quantity: 1 });
    assert.equal(await code(api.pay({ reference: b.reference, mockCard: 'declined' })), 'PAYMENT_DECLINED');
    assert.equal((await api.pay({ reference: b.reference })).status, 'paid');
    assert.equal(await code(api.pay({ reference: b.reference })), 'INVALID_TRANSITION'); // cannot pay twice
    assert.equal(await code(api.pay({ reference: b.reference, mockCard: '4242424242424242' })), 'VALIDATION'); // never a card number
  });

  test('cancelling gives the seats back once', async () => {
    const b = await api.createBooking({ eventId: 'ev-last-seat', tierId: 't-last-gen', quantity: 1 });
    assert.equal((await api.getEvent('ev-last-seat')).tiers[0].seatsLeft, 0);
    await api.cancelBooking(b.reference);
    assert.equal((await api.getEvent('ev-last-seat')).tiers[0].seatsLeft, 1);
    assert.equal(await code(api.cancelBooking(b.reference)), 'ALREADY_CANCELLED');
    assert.equal((await api.getEvent('ev-last-seat')).tiers[0].seatsLeft, 1);
  });

  test('an unpaid hold that runs out releases its seats; paying it then fails', async () => {
    const b = await api.createBooking({ eventId: 'ev-last-seat', tierId: 't-last-gen', quantity: 1 });
    nowMs += (api.HOLD_SECONDS + 1) * 1000;
    assert.equal((await api.getEvent('ev-last-seat')).tiers[0].seatsLeft, 1);
    assert.equal(await code(api.pay({ reference: b.reference })), 'INVALID_TRANSITION');
  });

  test('a paid booking is not released when time passes', async () => {
    const b = await api.createBooking({ eventId: 'ev-last-seat', tierId: 't-last-gen', quantity: 1 });
    await api.pay({ reference: b.reference });
    nowMs += (api.HOLD_SECONDS + 100) * 1000;
    assert.equal((await api.getEvent('ev-last-seat')).tiers[0].seatsLeft, 0);
  });
});

// ---------- contract: the mock has the SAME SHAPES as the real server ----------
test('CONTRACT: mock api responses have the same fields as the real API', async () => {
  api.resetMock({ delay: 0 });
  const server = createApp({ publicDir, repo: createMemoryRepository(), logger: { error() {} } });
  await new Promise((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, user, body) => (await fetch(base + p, {
    method, headers: { ...(user ? { 'x-user-id': user } : {}), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  })).json();
  const keys = (o) => Object.keys(o).sort();
  try {
    const ev = await call('POST', '/api/events', 'org', { title: 'T', city: 'Lagos', venue: 'V', startsAt: '2027-03-20T17:00:00Z' });
    const tier = await call('POST', `/api/events/${ev.id}/tiers`, 'org', { name: 'G', priceCents: 100, capacity: 5 });
    await call('POST', `/api/events/${ev.id}/publish`, 'org');
    const realList = (await call('GET', '/api/events')).events[0];
    const realDetail = await call('GET', `/api/events/${ev.id}`);
    const realBooking = await call('POST', '/api/bookings', 'ada', { eventId: ev.id, tierId: tier.id, quantity: 1 });
    const realPaid = await call('POST', `/api/bookings/${realBooking.reference}/pay`, 'ada');

    const mockList = (await api.listEvents()).events[0];
    const mockDetail = await api.getEvent('ev-lagos-tech');
    const mockBooking = await api.createBooking({ eventId: 'ev-lagos-tech', tierId: 't-lagos-gen', quantity: 1 });
    const mockPaid = await api.pay({ reference: mockBooking.reference });

    assert.deepEqual(keys(mockList), keys(realList), 'event list item');
    assert.deepEqual(keys(mockDetail), keys(realDetail), 'event detail');
    assert.deepEqual(keys(mockDetail.event), keys(realDetail.event), 'event');
    assert.deepEqual(keys(mockDetail.tiers[0]), keys(realDetail.tiers[0]), 'tier');
    // expiresAt is the one extra field: the real server adds it in Build 8.
    assert.deepEqual(keys(mockBooking).filter((k) => k !== 'expiresAt'), keys(realBooking), 'booking');
    assert.deepEqual(keys(mockPaid).filter((k) => k !== 'expiresAt'), keys(realPaid), 'paid booking');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// ---------- safety and structure rules from the build prompt ----------
function filesUnder(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? filesUnder(full) : [full];
  });
}

// Remove comments first: the rule is about CODE, and our comments explain the rule.
const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(^|\s)\/\/.*$/gm, '$1');

test('RULE: no file in public/ uses innerHTML or other ways to inject HTML', () => {
  const banned = /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/;
  for (const file of filesUnder(publicDir).filter((f) => /\.(js|html)$/.test(f))) {
    assert.ok(!banned.test(withoutComments(readFileSync(file, 'utf8'))), `${path.relative(publicDir, file)} must not inject HTML`);
  }
});

test('RULE: only api.js may call fetch (pages never do)', () => {
  for (const file of filesUnder(path.join(publicDir, 'js')).filter((f) => f.endsWith('.js'))) {
    if (path.basename(file) === 'api.js') continue;
    assert.ok(!/\bfetch\s*\(/.test(withoutComments(readFileSync(file, 'utf8'))), `${path.relative(publicDir, file)} must not call fetch`);
  }
});

test('RULE: every form control in the HTML has a label', () => {
  for (const name of ['index.html']) {
    const html = readFileSync(path.join(publicDir, name), 'utf8');
    const controls = [...html.matchAll(/<(?:input|select)\b[^>]*\bid="([^"]+)"[^>]*>/g)]
      .filter((m) => !/type="(?:submit|reset|hidden)"/.test(m[0])).map((m) => m[1]);
    assert.ok(controls.length >= 6);
    for (const id of controls) assert.ok(html.includes(`for="${id}"`), `${name}: #${id} has no <label for>`);
  }
  assert.ok(/lang="en"/.test(readFileSync(path.join(publicDir, 'event.html'), 'utf8')));
});

// ---------- the server serves the pages ----------
test('the server serves the pages, scripts and styles with the right types', async () => {
  const server = createApp({ publicDir, repo: createMemoryRepository(), logger: { error() {} } });
  await new Promise((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const [p, type] of [['/', /text\/html/], ['/event.html', /text\/html/], ['/css/styles.css', /text\/css/], ['/js/pages/home.js', /javascript/], ['/js/pages/event.js', /javascript/], ['/js/home-main.js', /javascript/]]) {
      const res = await fetch(base + p);
      assert.equal(res.status, 200, p);
      assert.match(res.headers.get('content-type'), type, p);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
