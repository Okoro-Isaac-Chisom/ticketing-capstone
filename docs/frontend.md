# Frontend (Build 6)

Plain HTML, CSS and JavaScript. No framework and no build step: the browser loads the files as they are.

## Files

| File | Job |
|---|---|
| `public/index.html`, `public/event.html` | The two pages (markup only) |
| `public/js/home-main.js`, `event-main.js` | One line each: start the page's code |
| `public/js/pages/home.js` | Browse, search, filter, sort |
| `public/js/pages/event.js` | Choose tickets, checkout with a countdown, pay, confirmation |
| `public/js/api.js` | **The only file that gets data.** Pages never call `fetch` |
| `public/js/mockData.js` | Fake events used by `api.js` for now |
| `public/js/format.js` | Money, dates, quantity checks and countdown text (pure functions) |
| `public/js/ui.js` | `el()` builds DOM nodes using text only, never `innerHTML` |
| `public/css/styles.css` | All styling |

## How data flows

```mermaid
flowchart LR
  page[pages/home.js, pages/event.js] --> api[api.js]
  api --> mock[mockData.js]
  api -. Build 7 .-> server[(Real API /api/...)]
```

In Build 7 only `api.js` changes: each function calls the real endpoint in `docs/api-examples.md`
and returns the same shape. A test (`CONTRACT` in `test/frontend.test.js`) already checks that the mock
and the real server have the same fields.

## Rules the code follows

- **Money** is whole cents everywhere. `formatPrice` in `format.js` is the only place it becomes text (`250000` shows as `₦2,500`).
- **Quantity** is a whole number from 1 to 10 and never more than the seats left (`checkQuantity`).
- **No `innerHTML`.** All text goes in as text, so an event title like `<img onerror=...>` is shown as plain words and never runs.
- **Sold out** is shown with the words "Sold out" (not only a colour), and its button and box are disabled.
- **Payment** uses a mock card chosen from a list. The page never asks for a card number.
- **Accessibility:** every control has a label, actions are buttons and navigation is links, errors use `role="alert"`, the countdown uses `role="timer"`, and focus moves to the next step.

## Known gap

The hold countdown comes from `expiresAt` in the mock. The real server adds expiry in Build 8,
so until then the real API will not send `expiresAt`.
