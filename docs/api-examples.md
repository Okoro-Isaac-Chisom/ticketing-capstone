# API examples (Builds 4 and 7)

Every call the API supports, in the order you would use them: sign up, create, publish, book, pay.
Start the server first:

```bash
npm start          # http://localhost:3000
```

Data is stored in a SQLite file (`data/ticketing.db`), so it survives a restart. Run `npm run seed` once to add
sample events. Ids and booking references are new every time: copy them from each response.
The easiest way to see everything work is `npm run api-demo` (with the server running in another terminal).

> **Windows PowerShell:** `curl` is an alias for something else there. Use `curl.exe` instead.

## Logging in

Protected calls need a signed token in the `Authorization` header:

```
Authorization: Bearer <token>
```

You get a token from signup or login. It expires after 2 hours. The old `x-user-id` header no longer works.

| Account type | Can do |
|---|---|
| `attendee` | Book, pay, cancel and see **their own** bookings |
| `organizer` | Create events and tiers, publish, see **their own** events |
| `staff` | Nothing yet (QR check-in arrives in Build 9) |

The role is checked on the server for every request. Nothing in the web page can change it.

## Errors

Every error has the same shape:

```json
{ "error": { "code": "SOLD_OUT", "message": "Only 1 ticket(s) left in General" } }
```

| Code | Status | When |
|---|---|---|
| `VALIDATION`, `BAD_JSON` | 400 | The input is missing or wrong |
| `UNAUTHENTICATED` | 401 | No token, or a bad, edited or expired token (the response also has `WWW-Authenticate: Bearer`) |
| `INVALID_CREDENTIALS` | 401 | Wrong password **or** unknown email (the same message for both) |
| `PAYMENT_DECLINED` | 402 | The mock card was declined; the booking stays pending |
| `FORBIDDEN` | 403 | Wrong kind of account, or not your event or booking |
| `NOT_FOUND` | 404 | No such event, tier, booking or route |
| `SOLD_OUT`, `INVALID_STATE`, `INVALID_TRANSITION`, `ALREADY_CANCELLED`, `EMAIL_TAKEN` | 409 | The request clashes with the current state |
| `PAYLOAD_TOO_LARGE` | 413 | Request body over 1 MB |
| `INTERNAL` | 500 | Unexpected server error (no details are sent) |

## 1. Sign up and log in

```bash
curl -s -X POST http://localhost:3000/api/auth/signup \
  -H 'content-type: application/json' \
  -d '{"name":"Olu","email":"olu@example.com","password":"at-least-8-chars","role":"organizer"}'
```

`201` with `{ "token": "...", "user": { "id", "name", "email", "role" } }`. `role` is `attendee` (the default),
`organizer` or `staff`. Passwords must be 8 to 128 characters. A repeated email gives `409 EMAIL_TAKEN`.

```bash
curl -s -X POST http://localhost:3000/api/auth/login \
  -H 'content-type: application/json' -d '{"email":"olu@example.com","password":"at-least-8-chars"}'

TOKEN=paste-the-token-here
curl -s http://localhost:3000/api/auth/me -H "authorization: Bearer $TOKEN"
```

## 2. Create an event (organizer)

```bash
curl -s -X POST http://localhost:3000/api/events \
  -H 'content-type: application/json' -H "authorization: Bearer $TOKEN" \
  -d '{"title":"Lagos Tech Meetup","city":"Lagos","venue":"Landmark Centre","startsAt":"2027-03-20T17:00:00Z"}'
```

`201` with the new **draft** event. Copy its `id`:

```bash
EVENT_ID=paste-the-id-here
```

## 3. Add a ticket tier (organizer)

`priceCents` is whole cents: 500000 is 5,000.00.

```bash
curl -s -X POST http://localhost:3000/api/events/$EVENT_ID/tiers \
  -H 'content-type: application/json' -H "authorization: Bearer $TOKEN" \
  -d '{"name":"General","priceCents":500000,"capacity":100}'
```

`201` with the tier (`sold: 0`, `seatsLeft: 100`). Copy its `id`:

```bash
TIER_ID=paste-the-id-here
```

## 4. Publish (and unpublish) an event (organizer)

```bash
curl -s -X POST http://localhost:3000/api/events/$EVENT_ID/publish -H "authorization: Bearer $TOKEN"
curl -s -X POST http://localhost:3000/api/events/$EVENT_ID/unpublish -H "authorization: Bearer $TOKEN"
```

An event with no tiers answers `409 INVALID_STATE`. Another organizer's event answers `403 FORBIDDEN`.

```bash
curl -s http://localhost:3000/api/my/events -H "authorization: Bearer $TOKEN"   # my events, drafts included
```

## 5. Search events (public)

Only published events appear. All query parameters are optional.

| Parameter | Meaning |
|---|---|
| `q` | Text in the title or venue (ignores case) |
| `city` | Exact city (ignores case) |
| `from`, `to` | Date range, `2026-12-01` or full ISO. A date-only `to` includes that whole day |
| `maxPriceCents` | Cheapest tier must cost at most this (whole cents) |
| `onlyAvailable` | `true` hides sold-out events |
| `sort` | `date` (default), `price` or `availability` |

```bash
curl -s 'http://localhost:3000/api/events?city=lagos&maxPriceCents=600000&sort=price'
curl -s http://localhost:3000/api/events/$EVENT_ID        # one event with its tiers
```

## 6. Book tickets (attendee)

Sign up a second account with `"role":"attendee"` and use its token:

```bash
ATTENDEE=paste-the-attendee-token-here
curl -s -X POST http://localhost:3000/api/bookings \
  -H 'content-type: application/json' -H "authorization: Bearer $ATTENDEE" \
  -d "{\"eventId\":\"$EVENT_ID\",\"tierId\":\"$TIER_ID\",\"quantity\":2}"
```

`201` with a **pending** booking and a short `reference`:

```bash
REF=paste-the-reference-here
```

## 7. Pay (mock payment, attendee)

```bash
# success (the default)
curl -s -X POST http://localhost:3000/api/bookings/$REF/pay -H "authorization: Bearer $ATTENDEE"

# a declined card: 402 PAYMENT_DECLINED, the booking stays pending, try again
curl -s -X POST http://localhost:3000/api/bookings/$REF/pay \
  -H 'content-type: application/json' -H "authorization: Bearer $ATTENDEE" -d '{"mockCard":"declined"}'
```

`mockCard` is `"success"` or `"declined"`. It is **not** a card number: never send real card details.

## 8. Cancel, look at, and list bookings (attendee, your own only)

```bash
curl -s -X POST http://localhost:3000/api/bookings/$REF/cancel -H "authorization: Bearer $ATTENDEE"   # unpaid only for now
curl -s http://localhost:3000/api/bookings/$REF -H "authorization: Bearer $ATTENDEE"
curl -s http://localhost:3000/api/bookings -H "authorization: Bearer $ATTENDEE"                        # all my bookings, newest first
```

Someone else's booking answers `403 FORBIDDEN`.
