# Security notes (Build 7)

## What protects what

| Risk | Defence | Where |
|---|---|---|
| Stolen password database | Passwords are stored only as a salted **scrypt** hash, never as text | `src/lib/password.js` |
| Guessing a hash one character at a time (timing) | Hashes are compared in **constant time** | `password.js`, `token.js` |
| Forged or edited login token | **HS256 signature** over header + payload; edited tokens fail | `src/lib/token.js` |
| `alg: none` forgery | Only `HS256` is accepted; any other algorithm is refused | `token.js` |
| A token lasts forever | Tokens **expire** (2 hours) | `authService.js` |
| Finding which emails have accounts | Wrong password and unknown email give the **same** error, and both do the same slow hashing work | `authService.js` |
| Promoting yourself to organizer | The role is read from the **database** on every request, not from the token or the page | `authService.authenticate`, `guards.js` |
| Reading someone else's booking | Ownership check in the service: `FORBIDDEN` | `bookingService.js` |
| Editing someone else's event | Ownership check in the service: `FORBIDDEN` | `eventService.js` |
| Script injection (XSS) | All text is added with `textContent`; no `innerHTML` anywhere (a test enforces it) | `public/js/ui.js` |
| Sending people to another site after login | `safeNext` allows only paths on this site | `public/js/session.js` |
| Leaking secrets | Never returned, never logged; the token goes only in the `Authorization` header (a test checks) | tests |

## Authentication vs authorization

- **Authentication** answers "who are you?": signup, login, the token. A failure is `401 UNAUTHENTICATED`.
- **Authorization** answers "what may you do?": the role check and the ownership checks. A failure is `403 FORBIDDEN`.

## Choices worth knowing about

- **Other people's bookings give 403, not 404.** The build prompt suggested 404 (so an attacker cannot tell a booking exists), but user story S13 says `FORBIDDEN`, so we follow the story. References are random, so guessing one is impractical.
- **Anyone can sign up as an organizer or staff.** That is what the build prompt specifies. It is harmless for organizers (they only reach their own events), and staff cannot do anything until Build 9 assigns them to events. A real product would require approval.
- **No `TOKEN_SECRET` means a random secret each run.** Safe, but everyone must log in again after a restart. Set `TOKEN_SECRET` (32+ characters) to keep sessions across restarts. Never commit it.

## Known gaps (planned or open)

- **No rate limiting** on login or signup, so passwords can be guessed quickly. Build 9.
- **No security headers** (Content-Security-Policy and others). Build 9.
- The token lives in **localStorage**, so a script injected into the page could read it. The no-`innerHTML` rule and the Build 9 CSP are what protect it.
- **No logout on the server.** Tokens are stateless, so "log out" forgets the token in the browser, but a copied token works until it expires.
- **No password reset** and no email check at signup.
- An expired token is only noticed when a request is rejected (the page then sends the person to log in).
