import {
  test,
  describe,
  beforeEach,
} from "node:test";
import assert from "node:assert/strict";
import {
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatPrice,
  formatDate,
  checkQuantity,
  secondsLeft,
  formatCountdown,
} from "../public/js/format.js";
import * as api from "../public/js/mockApi.js";
import * as realApi from "../public/js/api.js";
import * as session from "../public/js/session.js";
import {
  makeUser,
  TEST_SECRET,
} from "./helpers.js";
import { createApp } from "../src/http/app.js";
import { createMemoryRepository } from "../src/repositories/memory.js";

const publicDir =
  fileURLToPath(
    new URL(
      "../public",
      import.meta
        .url,
    ),
  );

// ---------- formatting (one function for money) ----------
describe("formatPrice", () => {
  test("whole cents become naira text", () => {
    assert.equal(
      formatPrice(
        250000,
      ),
      "₦2,500",
    );
    assert.equal(
      formatPrice(
        100,
      ),
      "₦1",
    );
    assert.equal(
      formatPrice(
        50,
      ),
      "₦0.50",
    );
    assert.equal(
      formatPrice(
        123456789,
      ),
      "₦1,234,567.89",
    );
    assert.equal(
      formatPrice(
        5,
      ),
      "₦0.05",
    );
    assert.equal(
      formatPrice(
        0,
      ),
      "Free",
    );
  });
  test("anything that is not whole, non-negative cents is refused", () => {
    for (const bad of [
      12.5,
      -1,
      "100",
      NaN,
      null,
      undefined,
    ])
      assert.throws(
        () =>
          formatPrice(
            bad,
          ),
        TypeError,
        String(
          bad,
        ),
      );
  });
});

test("formatDate shows Nigerian time (UTC+1)", () => {
  assert.equal(
    formatDate(
      "2027-03-20T17:00:00Z",
    ),
    "20 Mar 2027, 18:00",
  );
});

describe("checkQuantity", () => {
  test("accepts 1 to 10 within the seats left", () => {
    assert.deepEqual(
      checkQuantity(
        "2",
        50,
      ),
      {
        ok: true,
        quantity: 2,
      },
    );
    assert.deepEqual(
      checkQuantity(
        " 10 ",
        50,
      ),
      {
        ok: true,
        quantity: 10,
      },
    );
    assert.deepEqual(
      checkQuantity(
        "1",
        1,
      ),
      {
        ok: true,
        quantity: 1,
      },
    );
  });
  test("refuses blank, fractions, zero, negatives, above 10 and above the seats left", () => {
    for (const [
      raw,
      seats,
      pattern,
    ] of [
      [
        "",
        5,
        /how many/,
      ],
      [
        "   ",
        5,
        /how many/,
      ],
      [
        "abc",
        5,
        /whole number/,
      ],
      [
        "1.5",
        5,
        /whole number/,
      ],
      [
        "0",
        5,
        /at least 1/,
      ],
      [
        "-2",
        5,
        /at least 1/,
      ],
      [
        "11",
        50,
        /at most 10/,
      ],
      [
        "3",
        2,
        /Only 2 tickets left/,
      ],
      [
        "2",
        1,
        /Only 1 ticket left/,
      ],
    ]) {
      const r =
        checkQuantity(
          raw,
          seats,
        );
      assert.equal(
        r.ok,
        false,
        `"${raw}" should be refused`,
      );
      assert.match(
        r.message,
        pattern,
        `"${raw}"`,
      );
    }
  });
});

test("countdown helpers", () => {
  assert.equal(
    formatCountdown(
      605,
    ),
    "10:05",
  );
  assert.equal(
    formatCountdown(
      61,
    ),
    "01:01",
  );
  assert.equal(
    formatCountdown(
      0,
    ),
    "00:00",
  );
  assert.equal(
    formatCountdown(
      -5,
    ),
    "00:00",
  );
  assert.equal(
    secondsLeft(
      10_000,
      4_500,
    ),
    6,
  ); // rounds up so it never shows 00:00 early
  assert.equal(
    secondsLeft(
      10_000,
      20_000,
    ),
    0,
  ); // never negative
});

// ---------- the mock API behaves like the real one ----------
describe("mock api", () => {
  let nowMs;
  beforeEach(
    () => {
      nowMs =
        Date.parse(
          "2027-01-01T10:00:00Z",
        );
      api.resetMock(
        {
          delay: 0,
          now: () =>
            nowMs,
        },
      );
    },
  );
  const code =
    async (
      promise,
    ) => {
      try {
        await promise;
      } catch (e) {
        return e.code;
      }
      return null;
    };

  test("lists events sorted by date, with ties broken by title", async () => {
    const {
      events,
    } =
      await api.listEvents();
    const dates =
      events.map(
        (
          e,
        ) =>
          Date.parse(
            e.startsAt,
          ),
      );
    assert.deepEqual(
      dates,
      [
        ...dates,
      ].sort(
        (
          a,
          b,
        ) =>
          a -
          b,
      ),
    );
    const sameTime =
      events
        .filter(
          (
            e,
          ) =>
            e.startsAt ===
            "2027-03-20T17:00:00Z",
        )
        .map(
          (
            e,
          ) =>
            e.title,
        );
    assert.deepEqual(
      sameTime,
      [
        "Lagos Comedy Night",
        "Lagos Tech Meetup",
      ],
    );
  });

  test("search, city, price, date and availability filters", async () => {
    assert.deepEqual(
      (
        await api.listEvents(
          {
            q: "JAZZ",
          },
        )
      ).events.map(
        (
          e,
        ) =>
          e.id,
      ),
      [
        "ev-abuja-jazz",
      ],
    );
    assert.equal(
      (
        await api.listEvents(
          {
            city: "lagos",
          },
        )
      )
        .events
        .length,
      3,
    );
    assert.deepEqual(
      (
        await api.listEvents(
          {
            maxPriceCents: 0,
          },
        )
      ).events.map(
        (
          e,
        ) =>
          e.id,
      ),
      [
        "ev-ibadan-expo",
      ],
    );
    assert.deepEqual(
      (
        await api.listEvents(
          {
            from: "2027-03-27",
            to: "2027-03-27",
          },
        )
      ).events.map(
        (
          e,
        ) =>
          e.id,
      ),
      [
        "ev-abuja-jazz",
      ],
    );
    assert.ok(
      !(
        await api.listEvents(
          {
            onlyAvailable: true,
          },
        )
      ).events.some(
        (
          e,
        ) =>
          e.id ===
          "ev-abuja-sold",
      ),
    );
  });

  test("bad input is a VALIDATION error", async () => {
    for (const bad of [
      {
        maxPriceCents: 12.5,
      },
      {
        sort: "colour",
      },
      {
        from: "yesterday",
      },
      {
        from: "2027-05-01",
        to: "2027-01-01",
      },
    ]) {
      assert.equal(
        await code(
          api.listEvents(
            bad,
          ),
        ),
        "VALIDATION",
        JSON.stringify(
          bad,
        ),
      );
    }
  });

  test("a sold-out tier cannot be booked; unknown ids are NOT_FOUND", async () => {
    assert.equal(
      await code(
        api.createBooking(
          {
            eventId:
              "ev-lagos-tech",
            tierId:
              "t-lagos-vip",
            quantity: 1,
          },
        ),
      ),
      "SOLD_OUT",
    );
    assert.equal(
      await code(
        api.createBooking(
          {
            eventId:
              "nope",
            tierId:
              "x",
            quantity: 1,
          },
        ),
      ),
      "NOT_FOUND",
    );
    assert.equal(
      await code(
        api.createBooking(
          {
            eventId:
              "ev-lagos-tech",
            tierId:
              "x",
            quantity: 1,
          },
        ),
      ),
      "NOT_FOUND",
    );
    for (const quantity of [
      0,
      11,
      1.5,
      "2",
    ]) {
      assert.equal(
        await code(
          api.createBooking(
            {
              eventId:
                "ev-lagos-tech",
              tierId:
                "t-lagos-gen",
              quantity,
            },
          ),
        ),
        "VALIDATION",
      );
    }
  });

  test("booking takes seats, prices in whole cents, and starts pending with a hold", async () => {
    const b =
      await api.createBooking(
        {
          eventId:
            "ev-lagos-tech",
          tierId:
            "t-lagos-gen",
          quantity: 2,
        },
      );
    assert.equal(
      b.status,
      "pending",
    );
    assert.equal(
      b.totalCents,
      1_000_000,
    );
    assert.equal(
      Date.parse(
        b.expiresAt,
      ) -
        nowMs,
      api.HOLD_SECONDS *
        1000,
    );
    const {
      tiers,
    } =
      await api.getEvent(
        "ev-lagos-tech",
      );
    assert.equal(
      tiers[0]
        .seatsLeft,
      58,
    );
  });

  test("a declined card keeps the booking pending and a retry can succeed", async () => {
    const b =
      await api.createBooking(
        {
          eventId:
            "ev-lagos-tech",
          tierId:
            "t-lagos-gen",
          quantity: 1,
        },
      );
    assert.equal(
      await code(
        api.pay(
          {
            reference:
              b.reference,
            mockCard:
              "declined",
          },
        ),
      ),
      "PAYMENT_DECLINED",
    );
    assert.equal(
      (
        await api.pay(
          {
            reference:
              b.reference,
          },
        )
      )
        .status,
      "paid",
    );
    assert.equal(
      await code(
        api.pay(
          {
            reference:
              b.reference,
          },
        ),
      ),
      "INVALID_TRANSITION",
    ); // cannot pay twice
    assert.equal(
      await code(
        api.pay(
          {
            reference:
              b.reference,
            mockCard:
              "4242424242424242",
          },
        ),
      ),
      "VALIDATION",
    ); // never a card number
  });

  test("cancelling gives the seats back once", async () => {
    const b =
      await api.createBooking(
        {
          eventId:
            "ev-last-seat",
          tierId:
            "t-last-gen",
          quantity: 1,
        },
      );
    assert.equal(
      (
        await api.getEvent(
          "ev-last-seat",
        )
      )
        .tiers[0]
        .seatsLeft,
      0,
    );
    await api.cancelBooking(
      b.reference,
    );
    assert.equal(
      (
        await api.getEvent(
          "ev-last-seat",
        )
      )
        .tiers[0]
        .seatsLeft,
      1,
    );
    assert.equal(
      await code(
        api.cancelBooking(
          b.reference,
        ),
      ),
      "ALREADY_CANCELLED",
    );
    assert.equal(
      (
        await api.getEvent(
          "ev-last-seat",
        )
      )
        .tiers[0]
        .seatsLeft,
      1,
    );
  });

  test("an unpaid hold that runs out releases its seats; paying it then fails", async () => {
    const b =
      await api.createBooking(
        {
          eventId:
            "ev-last-seat",
          tierId:
            "t-last-gen",
          quantity: 1,
        },
      );
    nowMs +=
      (api.HOLD_SECONDS +
        1) *
      1000;
    assert.equal(
      (
        await api.getEvent(
          "ev-last-seat",
        )
      )
        .tiers[0]
        .seatsLeft,
      1,
    );
    assert.equal(
      await code(
        api.pay(
          {
            reference:
              b.reference,
          },
        ),
      ),
      "INVALID_TRANSITION",
    );
  });

  test("a paid booking is not released when time passes", async () => {
    const b =
      await api.createBooking(
        {
          eventId:
            "ev-last-seat",
          tierId:
            "t-last-gen",
          quantity: 1,
        },
      );
    await api.pay(
      {
        reference:
          b.reference,
      },
    );
    nowMs +=
      (api.HOLD_SECONDS +
        100) *
      1000;
    assert.equal(
      (
        await api.getEvent(
          "ev-last-seat",
        )
      )
        .tiers[0]
        .seatsLeft,
      0,
    );
  });
});

// ---------- contract: the mock has the SAME SHAPES as the real server ----------
test("CONTRACT: mock api responses have the same fields as the real API", async () => {
  api.resetMock(
    {
      delay: 0,
    },
  );
  const repo =
    createMemoryRepository();
  const server =
    createApp(
      {
        publicDir,
        repo,
        tokenSecret:
          TEST_SECRET,
        logger:
          {
            error() {},
          },
      },
    );
  await new Promise(
    (
      resolve,
    ) =>
      server.listen(
        0,
        resolve,
      ),
  );
  const base = `http://127.0.0.1:${server.address().port}`;
  const tokens =
    {
      org: (
        await makeUser(
          repo,
          {
            role: "organizer",
          },
        )
      )
        .token,
      ada: (
        await makeUser(
          repo,
        )
      )
        .token,
    };
  const call =
    async (
      method,
      p,
      user,
      body,
    ) =>
      (
        await fetch(
          base +
            p,
          {
            method,
            headers:
              {
                ...(user
                  ? {
                      authorization: `Bearer ${tokens[user]}`,
                    }
                  : {}),
                "content-type":
                  "application/json",
              },
            body: body
              ? JSON.stringify(
                  body,
                )
              : undefined,
          },
        )
      ).json();
  const keys =
    (
      o,
    ) =>
      Object.keys(
        o,
      ).sort();
  try {
    const ev =
      await call(
        "POST",
        "/api/events",
        "org",
        {
          title:
            "T",
          city: "Lagos",
          venue:
            "V",
          startsAt:
            "2027-03-20T17:00:00Z",
        },
      );
    const tier =
      await call(
        "POST",
        `/api/events/${ev.id}/tiers`,
        "org",
        {
          name: "G",
          priceCents: 100,
          capacity: 5,
        },
      );
    await call(
      "POST",
      `/api/events/${ev.id}/publish`,
      "org",
    );
    const realList =
      (
        await call(
          "GET",
          "/api/events",
        )
      )
        .events[0];
    const realDetail =
      await call(
        "GET",
        `/api/events/${ev.id}`,
      );
    const realBooking =
      await call(
        "POST",
        "/api/bookings",
        "ada",
        {
          eventId:
            ev.id,
          tierId:
            tier.id,
          quantity: 1,
        },
      );
    const realPaid =
      await call(
        "POST",
        `/api/bookings/${realBooking.reference}/pay`,
        "ada",
      );

    const mockList =
      (
        await api.listEvents()
      )
        .events[0];
    const mockDetail =
      await api.getEvent(
        "ev-lagos-tech",
      );
    const mockBooking =
      await api.createBooking(
        {
          eventId:
            "ev-lagos-tech",
          tierId:
            "t-lagos-gen",
          quantity: 1,
        },
      );
    const mockPaid =
      await api.pay(
        {
          reference:
            mockBooking.reference,
        },
      );

    assert.deepEqual(
      keys(
        mockList,
      ),
      keys(
        realList,
      ),
      "event list item",
    );
    assert.deepEqual(
      keys(
        mockDetail,
      ),
      keys(
        realDetail,
      ),
      "event detail",
    );
    assert.deepEqual(
      keys(
        mockDetail.event,
      ),
      keys(
        realDetail.event,
      ),
      "event",
    );
    assert.deepEqual(
      keys(
        mockDetail
          .tiers[0],
      ),
      keys(
        realDetail
          .tiers[0],
      ),
      "tier",
    );
    // Build 8: the real server now sends expiresAt too, so the shapes must match exactly.
    assert.deepEqual(
      keys(
        mockBooking,
      ),
      keys(
        realBooking,
      ),
      "booking",
    );
    assert.deepEqual(
      keys(
        mockPaid,
      ),
      keys(
        realPaid,
      ),
      "paid booking",
    );
  } finally {
    await new Promise(
      (
        resolve,
      ) =>
        server.close(
          resolve,
        ),
    );
  }
});

// ---------- safety and structure rules from the build prompt ----------
function filesUnder(
  dir,
) {
  return readdirSync(
    dir,
  ).flatMap(
    (
      name,
    ) => {
      const full =
        path.join(
          dir,
          name,
        );
      return statSync(
        full,
      ).isDirectory()
        ? filesUnder(
            full,
          )
        : [
            full,
          ];
    },
  );
}

// Remove comments first: the rule is about CODE, and our comments explain the rule.
const withoutComments =
  (
    text,
  ) =>
    text.replace(
      /\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(^|\s)\/\/.*$/gm,
      "$1",
    );

test("RULE: no file in public/ uses innerHTML or other ways to inject HTML", () => {
  const banned =
    /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/;
  for (const file of filesUnder(
    publicDir,
  ).filter(
    (
      f,
    ) =>
      /\.(js|html)$/.test(
        f,
      ),
  )) {
    assert.ok(
      !banned.test(
        withoutComments(
          readFileSync(
            file,
            "utf8",
          ),
        ),
      ),
      `${path.relative(publicDir, file)} must not inject HTML`,
    );
  }
});

test("RULE: only api.js may call fetch (pages never do)", () => {
  for (const file of filesUnder(
    path.join(
      publicDir,
      "js",
    ),
  ).filter(
    (
      f,
    ) =>
      f.endsWith(
        ".js",
      ),
  )) {
    if (
      path.basename(
        file,
      ) ===
      "api.js"
    )
      continue;
    assert.ok(
      !/\bfetch\s*\(/.test(
        withoutComments(
          readFileSync(
            file,
            "utf8",
          ),
        ),
      ),
      `${path.relative(publicDir, file)} must not call fetch`,
    );
  }
});

test("RULE: every form control in the HTML has a label", () => {
  for (const name of [
    "index.html",
    "login.html",
    "organizer.html",
  ]) {
    const html =
      readFileSync(
        path.join(
          publicDir,
          name,
        ),
        "utf8",
      );
    const controls =
      [
        ...html.matchAll(
          /<(?:input|select)\b[^>]*\bid="([^"]+)"[^>]*>/g,
        ),
      ]
        .filter(
          (
            m,
          ) =>
            !/type="(?:submit|reset|hidden)"/.test(
              m[0],
            ),
        )
        .map(
          (
            m,
          ) =>
            m[1],
        );
    assert.ok(
      controls.length >=
        4,
      `${name} should have controls`,
    );
    for (const id of controls)
      assert.ok(
        html.includes(
          `for="${id}"`,
        ),
        `${name}: #${id} has no <label for>`,
      );
  }
  for (const name of [
    "index.html",
    "event.html",
    "login.html",
    "tickets.html",
    "organizer.html",
  ]) {
    assert.ok(
      /lang="en"/.test(
        readFileSync(
          path.join(
            publicDir,
            name,
          ),
          "utf8",
        ),
      ),
      `${name} needs lang`,
    );
  }
});

// ---------- the server serves the pages ----------
test("the server serves the pages, scripts and styles with the right types", async () => {
  const server =
    createApp(
      {
        publicDir,
        repo: createMemoryRepository(),
        tokenSecret:
          TEST_SECRET,
        logger:
          {
            error() {},
          },
      },
    );
  await new Promise(
    (
      resolve,
    ) =>
      server.listen(
        0,
        resolve,
      ),
  );
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const [
      p,
      type,
    ] of [
      [
        "/",
        /text\/html/,
      ],
      [
        "/event.html",
        /text\/html/,
      ],
      [
        "/css/styles.css",
        /text\/css/,
      ],
      [
        "/js/pages/home.js",
        /javascript/,
      ],
      [
        "/js/pages/event.js",
        /javascript/,
      ],
      [
        "/js/home-main.js",
        /javascript/,
      ],
      [
        "/login.html",
        /text\/html/,
      ],
      [
        "/tickets.html",
        /text\/html/,
      ],
      [
        "/organizer.html",
        /text\/html/,
      ],
      [
        "/js/session.js",
        /javascript/,
      ],
      [
        "/js/pages/organizer.js",
        /javascript/,
      ],
    ]) {
      const res =
        await fetch(
          base +
            p,
        );
      assert.equal(
        res.status,
        200,
        p,
      );
      assert.match(
        res.headers.get(
          "content-type",
        ),
        type,
        p,
      );
    }
  } finally {
    await new Promise(
      (
        resolve,
      ) =>
        server.close(
          resolve,
        ),
    );
  }
});

// ---------- Build 7: session and the real api.js ----------
// A tiny fake of localStorage, so these tests do not need a browser.
const fakeStorage =
  () => {
    const data =
      new Map();
    return {
      getItem:
        (
          k,
        ) =>
          data.get(
            k,
          ) ??
          null,
      setItem:
        (
          k,
          v,
        ) =>
          data.set(
            k,
            String(
              v,
            ),
          ),
      removeItem:
        (
          k,
        ) =>
          data.delete(
            k,
          ),
    };
  };

describe("session", () => {
  beforeEach(
    () =>
      session.useStorage(
        fakeStorage(),
      ),
  );

  test("saves, reads and clears a session", () => {
    assert.equal(
      session.getSession(),
      null,
    );
    session.saveSession(
      {
        token:
          "t",
        user: {
          id: "u1",
          name: "Ada",
          role: "attendee",
        },
      },
    );
    assert.equal(
      session.getSession()
        .user
        .name,
      "Ada",
    );
    session.clearSession();
    assert.equal(
      session.getSession(),
      null,
    );
  });

  test('damaged stored data is treated as "not logged in", never a crash', () => {
    const storage =
      fakeStorage();
    session.useStorage(
      storage,
    );
    for (const bad of [
      "not json",
      "{}",
      '{"token":5}',
      '{"token":"t"}',
      "null",
    ]) {
      storage.setItem(
        "ticketing.session",
        bad,
      );
      assert.equal(
        session.getSession(),
        null,
        bad,
      );
    }
  });

  test("safeNext only allows paths on this site (no open redirect)", () => {
    assert.equal(
      session.safeNext(
        "/event.html?id=ev-1",
      ),
      "/event.html?id=ev-1",
    );
    assert.equal(
      session.safeNext(
        "/tickets.html",
      ),
      "/tickets.html",
    );
    for (const evil of [
      "https://evil.example",
      "//evil.example",
      "/\\evil.example",
      "javascript:alert(1)",
      "evil.example",
      "",
      null,
      undefined,
      42,
      "/ok\n/evil",
      "/<script>",
    ]) {
      assert.equal(
        session.safeNext(
          evil,
        ),
        "/index.html",
        String(
          evil,
        ),
      );
    }
    assert.equal(
      session.safeNext(
        "https://evil.example",
        "/organizer.html",
      ),
      "/organizer.html",
    );
  });

  test("homeFor sends organizers to their dashboard", () => {
    assert.equal(
      session.homeFor(
        {
          role: "organizer",
        },
      ),
      "/organizer.html",
    );
    assert.equal(
      session.homeFor(
        {
          role: "attendee",
        },
      ),
      "/index.html",
    );
    assert.equal(
      session.homeFor(
        null,
      ),
      "/index.html",
    );
  });
});

describe("real api.js (with a fake fetch)", () => {
  let calls;
  const reply =

      (
        status,
        json,
      ) =>
      async (
        path,
        options,
      ) => {
        calls.push(
          {
            path,
            options,
          },
        );
        return {
          ok:
            status <
            400,
          status,
          json: async () =>
            json,
        };
      };
  beforeEach(
    () => {
      calls =
        [];
      session.useStorage(
        fakeStorage(),
      );
    },
  );

  test("public calls send no token; the query string is built from the criteria", async () => {
    session.saveSession(
      {
        token:
          "secret-token",
        user: {
          id: "u",
          name: "A",
          role: "attendee",
        },
      },
    );
    realApi.useFetch(
      reply(
        200,
        {
          events:
            [],
        },
      ),
    );
    await realApi.listEvents(
      {
        q: "jazz",
        city: "",
        maxPriceCents: 500000,
        onlyAvailable: true,
        sort: "price",
      },
    );
    assert.equal(
      calls[0]
        .path,
      "/api/events?q=jazz&maxPriceCents=500000&onlyAvailable=true&sort=price",
    );
    assert.equal(
      calls[0]
        .options
        .headers
        .Authorization,
      undefined,
    );
  });

  test("protected calls send the bearer token; without a login they fail before any request", async () => {
    realApi.useFetch(
      reply(
        200,
        {
          bookings:
            [],
        },
      ),
    );
    await assert.rejects(
      () =>
        realApi.listMyBookings(),
      (
        e,
      ) =>
        e.code ===
        "UNAUTHENTICATED",
    );
    assert.equal(
      calls.length,
      0,
    );
    session.saveSession(
      {
        token:
          "abc.def.ghi",
        user: {
          id: "u",
          name: "A",
          role: "attendee",
        },
      },
    );
    await realApi.listMyBookings();
    assert.equal(
      calls[0]
        .options
        .headers
        .Authorization,
      "Bearer abc.def.ghi",
    );
  });

  test("ids are encoded in URLs, and bodies are JSON", async () => {
    session.saveSession(
      {
        token:
          "t",
        user: {
          id: "u",
          name: "A",
          role: "attendee",
        },
      },
    );
    realApi.useFetch(
      reply(
        200,
        {},
      ),
    );
    await realApi.pay(
      {
        reference:
          "A/B?",
        mockCard:
          "declined",
      },
    );
    assert.equal(
      calls[0]
        .path,
      "/api/bookings/A%2FB%3F/pay",
    );
    assert.equal(
      calls[0]
        .options
        .body,
      '{"mockCard":"declined"}',
    );
    assert.equal(
      calls[0]
        .options
        .headers[
        "Content-Type"
      ],
      "application/json",
    );
  });

  test("login and signup save the session; the password is never stored", async () => {
    realApi.useFetch(
      reply(
        200,
        {
          token:
            "tok",
          user: {
            id: "u1",
            name: "Ada",
            email:
              "a@x.com",
            role: "attendee",
          },
        },
      ),
    );
    const user =
      await realApi.login(
        {
          email:
            "a@x.com",
          password:
            "password123",
        },
      );
    assert.equal(
      user.name,
      "Ada",
    );
    assert.equal(
      session.getSession()
        .token,
      "tok",
    );
    assert.ok(
      !JSON.stringify(
        session.getSession(),
      ).includes(
        "password123",
      ),
    );
    realApi.logout();
    assert.equal(
      session.getSession(),
      null,
    );
  });

  test("server errors become ApiError with the same code and message", async () => {
    realApi.useFetch(
      reply(
        409,
        {
          error:
            {
              code: "SOLD_OUT",
              message:
                "Only 1 ticket(s) left",
            },
        },
      ),
    );
    await assert.rejects(
      () =>
        realApi.listEvents(),
      (
        e,
      ) =>
        e instanceof
          realApi.ApiError &&
        e.code ===
          "SOLD_OUT" &&
        e.status ===
          409 &&
        e.message ===
          "Only 1 ticket(s) left",
    );
  });

  test("a wrong password does NOT clear a session, but a rejected token does", async () => {
    session.saveSession(
      {
        token:
          "old",
        user: {
          id: "u",
          name: "A",
          role: "attendee",
        },
      },
    );
    realApi.useFetch(
      reply(
        401,
        {
          error:
            {
              code: "INVALID_CREDENTIALS",
              message:
                "Email or password is incorrect",
            },
        },
      ),
    );
    await assert.rejects(
      () =>
        realApi.login(
          {
            email:
              "a@x.com",
            password:
              "wrong",
          },
        ),
    );
    assert.ok(
      session.getSession(),
    );
    realApi.useFetch(
      reply(
        401,
        {
          error:
            {
              code: "UNAUTHENTICATED",
              message:
                "Your session is not valid.",
            },
        },
      ),
    );
    await assert.rejects(
      () =>
        realApi.listMyBookings(),
    );
    assert.equal(
      session.getSession(),
      null,
    );
  });

  test("a network failure and a non-JSON reply are friendly ApiErrors", async () => {
    realApi.useFetch(
      async () => {
        throw new TypeError(
          "fetch failed",
        );
      },
    );
    await assert.rejects(
      () =>
        realApi.listEvents(),
      (
        e,
      ) =>
        e.code ===
          "NETWORK" &&
        /reach the server/.test(
          e.message,
        ),
    );
    realApi.useFetch(
      async () => ({
        ok: false,
        status: 502,
        json: async () => {
          throw new Error(
            "not json",
          );
        },
      }),
    );
    await assert.rejects(
      () =>
        realApi.listEvents(),
      (
        e,
      ) =>
        e.status ===
          502 &&
        e.code ===
          "UNKNOWN",
    );
  });
});

test("RULE: the token is only ever put in the Authorization header, never in a URL", () => {
  for (const file of filesUnder(
    path.join(
      publicDir,
      "js",
    ),
  ).filter(
    (
      f,
    ) =>
      f.endsWith(
        ".js",
      ),
  )) {
    const code =
      withoutComments(
        readFileSync(
          file,
          "utf8",
        ),
      );
    assert.ok(
      !/[?&]token=/.test(
        code,
      ),
      `${path.relative(publicDir, file)} must not put the token in a URL`,
    );
    assert.ok(
      !/console\.log\(.*(token|password)/i.test(
        code,
      ),
      `${path.relative(publicDir, file)} must not log secrets`,
    );
  }
});

test("RULE: event.currentTarget is only saved into a variable (it is null after an await)", () => {
  for (const file of filesUnder(
    path.join(
      publicDir,
      "js",
    ),
  ).filter(
    (
      f,
    ) =>
      f.endsWith(
        ".js",
      ),
  )) {
    const uses =
      withoutComments(
        readFileSync(
          file,
          "utf8",
        ),
      ).match(
        /.*currentTarget.*/g,
      ) ??
      [];
    for (const line of uses) {
      assert.match(
        line,
        /const \w+ = e\.currentTarget;/,
        `${path.relative(publicDir, file)}: "${line.trim()}" must be saved before any await`,
      );
    }
  }
});
