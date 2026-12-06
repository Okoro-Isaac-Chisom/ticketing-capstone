# Demo script (about 8 minutes)

**Before you start (2 minutes):** `npm test` (all green), `npm run seed`, `npm start`. Open **three browser windows**:
a normal one, a private one, and a second private one (or three different browsers), so you can be three people at once.
Keep `http://localhost:3000` in each. Have `docs/ai-log.md` open in your editor.

## 1. The idea (30 seconds)

"Organizers publish events, attendees buy tickets, staff check people in with QR codes. It hides three hard problems:
overselling, refunds and waitlists. I will show the whole path, then the hard parts."

## 2. The full path in the browser (4 minutes)

| Who | Do this | Say this |
|---|---|---|
| Window 1: organizer | Sign up as an **organizer**. **My events** → create "Demo Night", add a tier "General" ₦5,000 with **1** ticket, **Publish** | "A draft is hidden until I publish. I could not publish without a tier." |
| Window 2: staff | Sign up as **staff**. | "Anyone can sign up as staff, so staff can only check in events the organizer assigns." |
| Window 1 | Under *Door staff* on the event, assign the staff email | |
| Window 3: attendee | Sign up as an **attendee**. Open "Demo Night", **Reserve** 1 ticket | "Seats are held while I pay. The countdown is the server's real deadline." |
| Window 3 | Pay with the **declined** test card, then the **working** one | "A declined card leaves the booking unpaid, so I can retry. No card number is ever typed." |
| Window 3 | **My tickets** → the **QR code** | "The QR holds only a booking reference and a signature: no name, no email. Edit one character and it is invalid." |
| Window 2: staff | **Check in** → pick the event, copy the code from the attendee's *Show the code as text*, paste, **Check in** | "ADMITTED, with the name." |
| Window 2 | Paste the **same code again** | "ALREADY USED, with the time it was first scanned." |
| Window 2 | Change one character of the code and check in | "INVALID TICKET." |

## 3. The three hard problems (2 minutes)

- **Overselling:** in a terminal, `npm run oversell`. "Before the fix, 50 people bought 1 seat. After: exactly one."
  Show the single `UPDATE ... WHERE sold + held + ? <= capacity` in `src/repositories/sqlite.js`.
- **Waitlist:** with the 1-ticket event sold out, Window 1's attendee... (use a 4th private window) **Join waitlist**.
  Then the first attendee goes to **My tickets** → **Cancel booking**: the refund amount is shown *before* confirming.
  The waitlisted person's **My tickets** now shows an **offer with a countdown**: "The seat is really held. Nobody else can book it."
- **Refunds:** "100% at 7+ days, 50% at 2+ days, nothing under 2 days. Exactly 7 days is 100%. Tested to the millisecond with a fake clock."

## 4. Proof it is solid (1 minute)

Show the green **Actions** tab on GitHub and `npm test` output. "Every push runs the tests. They include 50 simultaneous scans of one ticket
where exactly one is admitted, forged tickets, and a check that no page has inline scripts so the Content-Security-Policy holds."
Open `docs/security-checklist.md` and point at the **Open** section: "I list what I did not do."

## 5. "The AI got this wrong" (1 minute)

Pick ONE real story from your `docs/ai-log.md` and tell it as: *what I asked, what it gave me, how I noticed, what I changed.*
Stories from this project that are true (use the one you actually remember, in your own words):

1. **A click handler crashed after an `await`.** The AI used `e.currentTarget` after an `await`, where it is `null`. A test that
   drove the real page found it. Fix: save the button first. A test now guards it.
2. **The AI said a race was "hard to trigger in memory".** It was easy: 50 overlapping calls oversold even there. Writing the
   test showed it. Fix: atomic `reserveSeats` for both repositories.
3. **The build prompt and the user story disagreed** (404 or 403 for someone else's booking). The AI had to pick; I checked the story.
4. **A success message stayed green after an error** because they shared one paragraph.
5. **The mock and the real server had different fields** (`held` was missing in one). A contract test caught it.

## If something goes wrong

- **Port in use:** another server is running. Press Ctrl+C in that terminal, or `PORT=3001 npm start`.
- **Logged out suddenly:** the tokens last 2 hours; log in again.
- **Empty event list:** `npm run seed`.
- **No camera / no scanner:** paste the code, which always works.
