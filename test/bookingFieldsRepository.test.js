import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  mkdtempSync,
  rmSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { createMemoryRepository } from "../src/repositories/memory.js";
import { createSqliteRepository } from "../src/repositories/sqlite.js";
import { openDatabase } from "../src/db/connection.js";

// The same checks run against BOTH repositories, so they cannot drift apart.
const repositories =
  [
    [
      "memory",
      () =>
        createMemoryRepository(),
    ],
    [
      "sqlite",
      () =>
        createSqliteRepository(
          openDatabase(
            ":memory:",
          ),
        ),
    ],
  ];

async function seed(
  repo,
) {
  await repo.insertEvent(
    {
      id: "e1",
      organizerId:
        "org1",
      title:
        "Show",
      city: "Lagos",
      venue:
        "Hall",
      startsAt:
        "2026-12-20T17:00:00.000Z",
      status:
        "PUBLISHED",
      createdAt:
        "2026-11-01T00:00:00.000Z",
    },
  );
  await repo.insertTier(
    {
      id: "t1",
      eventId:
        "e1",
      name: "General",
      priceCents: 5000,
      capacity: 100,
      sold: 0,
    },
  );
}

const booking =
  (
    n,
    extra = {},
  ) => ({
    id: `b${n}`,
    reference: `REF${n}`,
    userId:
      "u1",
    eventId:
      "e1",
    tierId:
      "t1",
    quantity: 1,
    totalCents: 5000,
    status:
      "pending",
    createdAt:
      "2026-12-01T09:00:00.000Z",
    ...extra,
  });

for (const [
  name,
  make,
] of repositories) {
  test(`${name}: an unpaid booking keeps its expiry time`, async () => {
    const repo =
      make();
    await seed(
      repo,
    );
    await repo.insertBooking(
      booking(
        1,
        {
          expiresAt:
            "2026-12-01T09:15:00.000Z",
        },
      ),
    );
    const saved =
      await repo.getBookingByReference(
        "REF1",
      );
    assert.equal(
      saved.expiresAt,
      "2026-12-01T09:15:00.000Z",
    );
  });

  test(`${name}: a booking with no expiry has no expiresAt field at all`, async () => {
    const repo =
      make();
    await seed(
      repo,
    );
    await repo.insertBooking(
      booking(
        1,
      ),
    );
    const saved =
      await repo.getBookingByReference(
        "REF1",
      );
    assert.equal(
      "expiresAt" in
        saved,
      false,
    );
    assert.equal(
      "refundCents" in
        saved,
      false,
    );
    assert.equal(
      "refundId" in
        saved,
      false,
    );
  });

  test(`${name}: listExpiredPending returns only unpaid bookings whose time is up`, async () => {
    const repo =
      make();
    await seed(
      repo,
    );
    await repo.insertBooking(
      booking(
        1,
        {
          expiresAt:
            "2026-12-01T10:00:00.000Z",
        },
      ),
    );
    await repo.insertBooking(
      booking(
        2,
        {
          expiresAt:
            "2026-12-01T10:30:00.000Z",
        },
      ),
    );
    await repo.insertBooking(
      booking(
        3,
        {
          expiresAt:
            "2026-12-01T10:00:00.000Z",
          status:
            "paid",
        },
      ),
    );
    await repo.insertBooking(
      booking(
        4,
      ),
    ); // no expiry at all
    const refs =
      async (
        nowIso,
      ) =>
        (
          await repo.listExpiredPending(
            nowIso,
          )
        ).map(
          (
            b,
          ) =>
            b.reference,
        );

    assert.deepEqual(
      await refs(
        "2026-12-01T09:59:59.999Z",
      ),
      [],
    ); // 1 ms too early
    assert.deepEqual(
      await refs(
        "2026-12-01T10:00:00.000Z",
      ),
      [
        "REF1",
      ],
    ); // exactly on time counts
    assert.deepEqual(
      await refs(
        "2026-12-01T10:15:00.000Z",
      ),
      [
        "REF1",
      ],
    ); // paid and no-expiry are never listed
    assert.deepEqual(
      await refs(
        "2026-12-01T11:00:00.000Z",
      ),
      [
        "REF1",
        "REF2",
      ],
    ); // oldest first
  });

  test(`${name}: transitionBooking saves the refund details in the same step`, async () => {
    const repo =
      make();
    await seed(
      repo,
    );
    await repo.insertBooking(
      booking(
        1,
        {
          status:
            "paid",
          chargeId:
            "ch_1",
        },
      ),
    );

    const moved =
      await repo.transitionBooking(
        "REF1",
        "paid",
        "refunded",
        {
          refundCents: 2500,
          refundId:
            "re_1",
        },
      );
    assert.equal(
      moved,
      true,
    );
    const saved =
      await repo.getBookingByReference(
        "REF1",
      );
    assert.equal(
      saved.status,
      "refunded",
    );
    assert.equal(
      saved.refundCents,
      2500,
    );
    assert.equal(
      saved.refundId,
      "re_1",
    );
    assert.equal(
      saved.chargeId,
      "ch_1",
    ); // the old charge id is kept

    // A second try finds the booking already moved: it must lose, and change nothing.
    const again =
      await repo.transitionBooking(
        "REF1",
        "paid",
        "refunded",
        {
          refundCents: 9999,
          refundId:
            "re_2",
        },
      );
    assert.equal(
      again,
      false,
    );
    assert.equal(
      (
        await repo.getBookingByReference(
          "REF1",
        )
      )
        .refundCents,
      2500,
    );
  });
}

test("migration: an old database without the Build 8 booking columns is upgraded in place", () => {
  const dir =
    mkdtempSync(
      path.join(
        os.tmpdir(),
        "ticketing-",
      ),
    );
  const file =
    path.join(
      dir,
      "old.db",
    );
  try {
    // Build an OLD bookings table (no expires_at, refund_cents or refund_id) with one row in it.
    const old =
      new DatabaseSync(
        file,
      );
    old.exec(`CREATE TABLE bookings (
      id TEXT PRIMARY KEY, reference TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL,
      event_id TEXT NOT NULL, tier_id TEXT NOT NULL, quantity INTEGER NOT NULL,
      total_cents INTEGER NOT NULL, status TEXT NOT NULL, charge_id TEXT, created_at TEXT NOT NULL)`);
    old
      .prepare(
        "INSERT INTO bookings VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        "b1",
        "OLD123",
        "u1",
        "e1",
        "t1",
        2,
        10000,
        "paid",
        "ch_old",
        "2026-11-01T00:00:00.000Z",
      );
    old.close();

    // Opening it with the new code must add the columns and keep the old row.
    const db =
      openDatabase(
        file,
      );
    const columns =
      db
        .prepare(
          "PRAGMA table_info(bookings)",
        )
        .all()
        .map(
          (
            c,
          ) =>
            c.name,
        );
    for (const wanted of [
      "expires_at",
      "refund_cents",
      "refund_id",
    ]) {
      assert.ok(
        columns.includes(
          wanted,
        ),
        `missing column ${wanted}`,
      );
    }
    const repo =
      createSqliteRepository(
        db,
      );
    const kept =
      db
        .prepare(
          "SELECT status, charge_id FROM bookings WHERE reference = ?",
        )
        .get(
          "OLD123",
        );
    assert.equal(
      kept.status,
      "paid",
    );
    assert.equal(
      kept.charge_id,
      "ch_old",
    );
    repo.close();

    // Opening it a second time must not fail (the upgrade is safe to repeat).
    openDatabase(
      file,
    ).close();
  } finally {
    rmSync(
      dir,
      {
        recursive: true,
        force: true,
      },
    );
  }
});



