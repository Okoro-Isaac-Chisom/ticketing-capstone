// The app asks a "clock" for the time instead of calling new Date() everywhere.
// In real use it is the system clock. In tests it is a fake clock that we move by hand,
// so no test ever has to wait 15 real minutes.

export const systemClock =
  Object.freeze(
    {
      now: () =>
        new Date(),
    },
  );

export function createFakeClock(
  start,
) {
  let current =
    new Date(
      start,
    ).getTime();
  if (
    Number.isNaN(
      current,
    )
  )
    throw new Error(
      "createFakeClock needs a valid start date",
    );
  return {
    now: () =>
      new Date(
        current,
      ),
    advance(
      ms,
    ) {
      current +=
        ms;
    }, // move time forward
    set(
      date,
    ) {
      const t =
        new Date(
          date,
        ).getTime();
      if (
        Number.isNaN(
          t,
        )
      )
        throw new Error(
          "set needs a valid date",
        );
      current =
        t;
    },
  };
}
