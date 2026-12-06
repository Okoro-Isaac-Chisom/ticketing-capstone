# Frontend (Build 6)

Plain HTML, CSS and JavaScript. No framework and no build step: the browser loads the files as they are.

## Files

| File | Job |
|---|---|
| `public/index.html`, `public/event.html` | The two pages (markup only) |
| `public/js/home-main.js`, `event-main.js` | One line each: start the page's code |
| `public/js/pages/home.js` | Browse, search, filter, sort |
| `public/js/pages/event.js` | Choose tickets, checkout with a countdown, pay, confirmation |
| `public/js/pages/login.js`, `tickets.js`, `organizer.js` | Login and signup, my tickets, the organizer dashboard |
| `public/js/api.js` | **The only file that gets data.** It calls the real server with `fetch` and sends the token. Pages never call `fetch` |
| `public/js/session.js` | Remembers the logged-in person (token and user) and checks safe redirects |
| `public/js/nav.js` | The header links, which depend on who is logged in |
| `public/js/mockApi.js`, `mockData.js` | The Build 6 fake backend. No page uses it now; tests use it and check its shapes match the real API |
| `public/js/format.js` | Money, dates, quantity checks and countdown text (pure functions) |
| `public/js/ui.js` | `el()` builds DOM nodes using text only, never `innerHTML` |
| `public/css/styles.css` | All styling |

## How data flows

```mermaid
flowchart LR
  page[pages/*.js] --> api[api.js]
  api --> session[session.js]
  api --> server[(Real API /api/...)]
```

Since Build 7 `api.js` calls the real endpoints in `docs/api-examples.md`. The pages did not need to change much
because it returns the same shapes the Build 6 mock did (a `CONTRACT` test in `test/frontend.test.js` keeps the mock honest).

## Rules the code follows

- **Money** is whole cents everywhere. `formatPrice` in `format.js` is the only place it becomes text (`250000` shows as `₦2,500`).
- **Quantity** is a whole number from 1 to 10 and never more than the seats left (`checkQuantity`).
- **No `innerHTML`.** All text goes in as text, so an event title like `<img onerror=...>` is shown as plain words and never runs.
- **Sold out** is shown with the words "Sold out" (not only a colour), and its button and box are disabled.
- **Payment** uses a mock card chosen from a list. The page never asks for a card number.
- **Accessibility:** every control has a label, actions are buttons and navigation is links, errors use `role="alert"`, the countdown uses `role="timer"`, and focus moves to the next step.

## Login in the browser

- `api.js` sends `Authorization: Bearer <token>` on protected calls and forgets the session if the server answers `UNAUTHENTICATED`.
- Hiding a link or a form (for example "My events" for attendees) only makes the page tidy. **The server checks the role on every request.**
- After login the page returns to where the person came from (`?next=`), but only to a path on this site.
- A click handler must save `e.currentTarget` in a variable **before** any `await` (it is `null` afterwards). A test checks this.

## Build 8 screens

- **Cancel** first asks the server what the refund would be (`cancel-preview`) and shows it. Nothing happens until the person confirms.
- **Sold-out tiers** offer "Join waitlist". **My tickets** shows places in line, and offers with a countdown and an Accept button.
- **Accepting** opens checkout for those seats (`event.html?id=...&resume=REF`). The same link continues payment for any unpaid booking.
- The checkout countdown now comes from the server's `expiresAt`, so it is always true.

## Build 9 screens

- **My tickets:** a paid booking shows its **QR code**, drawn on a `<canvas>` (no images or HTML strings, so the strict Content-Security-Policy is happy), plus the code as text with a Copy button.
- **Check in** (`checkin.html`, staff only): choose the event, then paste or scan a code. The answer is a big word first (ADMITTED, ALREADY USED, INVALID TICKET, WRONG EVENT, CANCELLED, ...), never colour alone. The server decides; the page only shows it.
- **Door staff** on the organizer dashboard assigns staff accounts to an event by email.
- Camera scanning appears only in browsers that can read QR codes themselves (`BarcodeDetector`). Pasting always works.
