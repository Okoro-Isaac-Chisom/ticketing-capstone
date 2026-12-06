# Security checklist

What we protect, how, and which test would fail if the protection were removed.
(Tick = done and tested. "Open" = known gap, listed honestly at the bottom.)

## Accounts and sessions

- [x] **Passwords are never stored.** Only a salted `scrypt` hash. `src/lib/password.js` · `test/auth.test.js`
- [x] **Login tokens are signed and expire** (HS256, 2 hours). An edited, expired or `alg:none` token is refused. `src/lib/token.js` · `test/auth.test.js`
- [x] **Wrong password and unknown email look identical** (same message, same work done), so the login form cannot be used to find accounts. `authService.js`
- [x] **The role is read from the database on every request**, never trusted from the token or the page. `authService.authenticate` · test: "a token that claims organizer is not enough"
- [x] **Ownership checks:** organizers touch only their own events; attendees see only their own bookings. `eventService.js`, `bookingService.js`

## Tickets and the door

- [x] **QR codes are signed** (HMAC-SHA256, constant-time compare). An edited or made-up code is `INVALID_TICKET`. `src/lib/ticketToken.js` · `test/ticketToken.test.js`
- [x] **No personal data in the QR code:** only a booking reference and a time. (The attendee's name is shown to staff by the server, not stored in the code.) · test: "carries no personal data"
- [x] **A different secret for tickets** than for logins, so neither can pass as the other. `config.js` · tests in `ticketToken.test.js`, `security.test.js`
- [x] **A code only counts if the DATABASE agrees:** the booking must exist, be for this event, and still be paid. Cancelled, refunded and unpaid bookings are refused. `checkinService.js`
- [x] **Only staff assigned to the event by its organizer can check in.** Anyone can sign up as staff, so this is what stops strangers marking other people's tickets as used. `staffService.js` · `test/checkin.test.js`
- [x] **A ticket is admitted exactly once**, even if 50 scans arrive together: one atomic `UPDATE ... WHERE status = 'paid'`. A repeat shows when it was first used. · test: "50 scans of the SAME ticket at once"

## The web page

- [x] **Content-Security-Policy:** only our own scripts and styles; no inline code, no `eval`, no other sites, no framing. `src/http/securityHeaders.js` · `test/security.test.js`
- [x] **The pages obey that policy:** no inline `<script>`, no `onclick=`, no `style=`. A test scans every page.
- [x] **No `innerHTML` anywhere:** text is added with `textContent`, so a hostile event name is shown as plain words. `public/js/ui.js` · `test/frontend.test.js`
- [x] **Other headers:** `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, `Permissions-Policy` (camera only for our own pages), `Cross-Origin-*`. API answers are `no-store`.
- [x] **Redirects stay on our site** (`?next=` only allows our own paths). `session.safeNext`
- [x] **Files are served only from `public/`:** `../` tricks and symlinks are refused. `src/http/app.js` · `test/httpApp.test.js`

## Abuse

- [x] **Rate limits per IP address:** login 10 per 15 minutes, signup 20 per hour, check-in 300 per minute. Answers `429` with `Retry-After`. `src/lib/rateLimit.js` · `test/rateLimit.test.js`
- [x] **Request bodies are limited to 1 MB**, quantities to 1 to 10, passwords to 8 to 128 characters.

## Data

- [x] **No SQL injection:** every query uses `?` placeholders. · test: "placeholders make SQL injection harmless"
- [x] **The database refuses bad data** (`CHECK`, `UNIQUE`, foreign keys) even if our code has a bug. `src/db/schema.sql`
- [x] **Money is whole cents,** never decimals.
- [x] **Errors reveal nothing:** unexpected errors become a plain `500`; details go to the server log only.

## Secrets

- [x] **No secret in Git.** `.env` and `data/` are ignored; `.env.example` has placeholders only. · tests: "secrets are not in the repository"
- [x] **Production refuses to start without both secrets** (no fallback value). In development they are made once and kept in `data/dev-secrets.json`. `src/config.js` · `test/security.test.js`
- [x] **CI uses throw-away values** clearly labelled `ci-only-...`. `.github/workflows/ci.yml`

## Automation

- [x] **Tests run on every push and pull request** (`.github/workflows/ci.yml`) with read-only permissions.

---

## Open (not done, and why it matters)

- [ ] **HTTPS.** The app speaks plain HTTP. Anything real must sit behind HTTPS (and then add `Strict-Transport-Security`). Without it, passwords and tokens cross the network readable.
- [ ] **Behind a proxy, rate limits see one IP.** We use the TCP address; a deployment behind a load balancer must be configured to use the real client address safely.
- [ ] **Login is limited per IP only,** not per account. A spread-out attack on one account would not be slowed.
- [ ] **Tokens cannot be revoked.** "Log out" forgets the token in the browser; a copied token works until it expires (2 hours).
- [ ] **The token is kept in `localStorage`,** readable by any script that runs on the page. The CSP and the no-`innerHTML` rule are what protect it. A cookie with `HttpOnly` would be stronger (and needs CSRF protection).
- [ ] **No password reset, no email verification, no password-strength check** beyond the length.
- [ ] **Anyone can sign up as an organizer or staff** (the course design). A real product would approve them.
- [ ] **Refund and cancel are two steps** (claim, then move money). A crash between them would need a retry job.
- [ ] **No audit log** of who checked in or cancelled what (check-ins do record the staff member).
- [ ] **Dependencies:** the project has none of its own, but it vendors one file (`public/js/qr.js`) that would need updating by hand if a flaw were found. See `docs/third-party.md`.
