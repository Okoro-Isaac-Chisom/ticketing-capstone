## Build 8

**Asked:** Build 8 prompt (refunds, waitlist offers with a time limit, expiry of unpaid bookings, a controllable clock). The exact refund rules were not given, so I asked the AI to propose a policy: full refund 7 or more days before the event, half from 2 to 7 days, nothing under 2 days, in whole cents, rounding down.
**Came back:** A clock the tests can control, the refund policy with boundary tests, a refund method on the mock payment gateway, expiry and refund columns in both repositories (with an upgrade step for old database files), booking holds of 15 minutes, refunds for paid bookings, 26 lifecycle tests, then a waitlist: new table, service, 24 tests, and three API routes. 296 tests pass.
**What was wrong / questionable:**

1. My first edit to schema.sql replaced the whole file, so every SQLite test failed with "no such table: users". The test run caught it before I committed.
2. Two old tests still described Build 7 rules: one expected "a paid booking cannot be cancelled yet", and the test gateway had no refund method, which crashed with INTERNAL instead of the expected error. The contract test also still removed expiresAt from the real booking.
3. The AI found a real bug in pay: if the hold ran out, or a second pay request arrived, while the card was being charged, the person was charged for a booking that could no longer be paid.
4. Waitlist design choices to check: the waitlist is first come, first served, so nobody skips ahead of someone who needs more seats. Offers only move on when something checks for expiry (booking, listing, paying, joining), because there is no background timer yet. If the first person needs more seats than are free, the freed seats can still be booked directly by someone else.
5. The mock API (public/js/mockApi.js) still holds seats for 10 minutes and still refuses to cancel a paid booking, so it no longer matches the real server in those two places. The pages do not use it, only tests do.
6. The HTTP tests for the waitlist routes were not added in this build.
   **What I changed:** Restored the full schema.sql and re-ran the tests. Rewrote the old cancel test into two tests (unpaid and paid), gave the test gateway a refund method, and changed the contract test to expect expiresAt. Fixed the pay bug: the booking is only marked paid if it is still pending, and any other charge is returned automatically (tests cover both cases). Left items 4 to 6 as known limits for a later build.

## Build 7 (reconstructed)

**Asked:** Not recorded at the time. Written afterwards from the commit message "Build 7: login, roles and connected app".
**Came back:** Signup and login, three roles, private data, and the website talking to the real API (from the commit message and the tests that exist).
**What was wrong / questionable:** Unknown. The original prompts and review notes were not saved.
**What I changed:** Nothing in this entry. The original author should replace it with the real notes.

## Build 6 (reconstructed)

**Asked:** Not recorded at the time. Written afterwards from the commit message "Build 6: frontend on mock data".
**Came back:** The pages working on mock data (browse, filter, view an event, choose tickets, checkout with a countdown).
**What was wrong / questionable:** Unknown. The original prompts and review notes were not saved.
**What I changed:** Nothing in this entry. The original author should replace it with the real notes.
