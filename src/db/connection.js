import { DatabaseSync } from "node:sqlite";
import {
  mkdirSync,
  readFileSync,
} from "node:fs";
import path from "node:path";

// Open (or create) a SQLite database and make sure the tables exist.
// Use ':memory:' for a throw-away database (tests, demos).
export function openDatabase(
  file,
) {
  if (
    file !==
    ":memory:"
  )
    mkdirSync(
      path.dirname(
        path.resolve(
          file,
        ),
      ),
      {
        recursive: true,
      },
    );
  const db =
    new DatabaseSync(
      file,
    );
  db.exec(
    "PRAGMA foreign_keys = ON",
  ); // SQLite ignores FOREIGN KEY unless you ask it to check them
  if (
    file !==
    ":memory:"
  )
    db.exec(
      "PRAGMA journal_mode = WAL",
    ); // safer, faster writes for a file
  db.exec(
    readFileSync(
      new URL(
        "./schema.sql",
        import.meta
          .url,
      ),
      "utf8",
    ),
  );
  migrate(
    db,
  );
  return db;
}

// CREATE TABLE IF NOT EXISTS leaves an OLD table as it was. A database file made in
// an earlier build is missing newer columns, so we add them here.
function migrate(
  db,
) {
  // Build 7: the users table gained password_hash.
  // (That table was always empty: nobody could sign up before Build 7.)
  const userColumns =
    db
      .prepare(
        "PRAGMA table_info(users)",
      )
      .all()
      .map(
        (
          c,
        ) =>
          c.name,
      );
  if (
    !userColumns.includes(
      "password_hash",
    )
  ) {
    db.exec(
      "ALTER TABLE users ADD COLUMN password_hash TEXT NOT NULL DEFAULT ''",
    );
  }

  // Build 8: unpaid bookings expire, and paid bookings can be refunded.
  // Old rows get NULL in the new columns, which means "no expiry" and "no refund".
  const bookingColumns =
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
  if (
    !bookingColumns.includes(
      "expires_at",
    )
  ) {
    db.exec(
      "ALTER TABLE bookings ADD COLUMN expires_at TEXT",
    );
  }
  if (
    !bookingColumns.includes(
      "refund_cents",
    )
  ) {
    db.exec(
      "ALTER TABLE bookings ADD COLUMN refund_cents INTEGER CHECK (refund_cents IS NULL OR refund_cents >= 0)",
    );
  }
  if (
    !bookingColumns.includes(
      "refund_id",
    )
  ) {
    db.exec(
      "ALTER TABLE bookings ADD COLUMN refund_id TEXT",
    );
  }
  // This index is created HERE, after the column is sure to exist. In schema.sql it
  // would crash on an old database, because schema.sql runs before this function.
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_bookings_expiry ON bookings (status, expires_at)",
  );
}
