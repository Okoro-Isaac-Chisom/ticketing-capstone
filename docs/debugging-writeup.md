# Debugging write-up

> Your instructor gives you `docs/debugging-exercise.md`. Write your answer here, in your own words.
> This is a TEMPLATE. Nothing below is filled in for you except the examples in the last section.

## 1. The symptom

What did you see go wrong? (an error message, a wrong number, something that did nothing)

## 2. How I reproduced it

The exact steps or the test that makes it fail every time. (A bug you cannot repeat is very hard to fix.)

## 3. What I thought it was, and what I checked

List your guesses and how you tested each one. It is fine if early guesses were wrong.

## 4. The cause

One or two sentences: the line or idea that was actually wrong, and WHY it caused the symptom.

## 5. The fix

What you changed.

## 6. How I know it is fixed, and how it cannot come back

The test you added (it should fail without the fix and pass with it).

---

## Real bugs from THIS project you could write about (check them against your own memory of what happened)

1. **`e.currentTarget` was `null`** (Build 7). Pressing Publish on an event with no tiers crashed with
   `Cannot set properties of null`. Cause: after an `await`, a click event's `currentTarget` is reset to `null`.
   Fix: save the button in a variable before the `await`. Guard: `RULE: event.currentTarget is only saved into a variable`
   in `test/frontend.test.js`.
2. **Overselling** (Build 5). 50 requests for the last seat all succeeded. Cause: read, check, then save are three steps
   and other requests slip in between. Fix: one atomic `UPDATE ... WHERE sold + held + ? <= capacity`.
3. **A booking message stayed green after an error** (Build 8). A success notice and an error shared one paragraph, so a later
   error kept the success styling. Fix: one `showMessage` helper that sets the style every time.
4. **The in-memory repository had no `held` field** (Build 8). The contract test noticed that tiers looked different from the
   two repositories. Fix: set `held: 0` in the service that creates tiers, not in one repository.
