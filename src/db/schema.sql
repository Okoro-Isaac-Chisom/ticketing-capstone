-- The database schema. Constraints are the LAST line of defence: even if our
-- JavaScript has a bug, the database refuses data that breaks these rules.

CREATE TABLE IF NOT EXISTS users (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  email      TEXT NOT NULL UNIQUE,
  role       TEXT NOT NULL CHECK (role IN ('organizer', 'attendee', 'staff')),
  password_hash TEXT NOT NULL,                      -- NEVER the password itself
  created_at TEXT NOT NULL
);

-- organizer_id and user_id are not foreign keys: events from Build 5's seed data belong to
-- a made-up organizer, and SQLite cannot add a foreign key to a table that already has data.
CREATE TABLE IF NOT EXISTS events (
  id           TEXT PRIMARY KEY,
  organizer_id TEXT NOT NULL,
  title        TEXT NOT NULL CHECK (length(trim(title)) > 0),
  city         TEXT NOT NULL CHECK (length(trim(city)) > 0),
  venue        TEXT NOT NULL CHECK (length(trim(venue)) > 0),
  starts_at    TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('DRAFT', 'PUBLISHED')),
  created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ticket_tiers (
  id          TEXT PRIMARY KEY,
  event_id    TEXT NOT NULL REFERENCES events (id),
  name        TEXT NOT NULL CHECK (length(trim(name)) > 0),
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),   -- money is whole cents
  capacity    INTEGER NOT NULL CHECK (capacity >= 1),
  sold        INTEGER NOT NULL DEFAULT 0,
  -- The safety net for overselling: sold can never go below 0 or above capacity.
  CHECK (sold >= 0 AND sold <= capacity)
);

CREATE TABLE IF NOT EXISTS bookings (
  id          TEXT PRIMARY KEY,
  reference   TEXT NOT NULL UNIQUE,                         -- no two bookings share a code
  user_id     TEXT NOT NULL,
  event_id    TEXT NOT NULL REFERENCES events (id),
  tier_id     TEXT NOT NULL REFERENCES ticket_tiers (id),
  quantity    INTEGER NOT NULL CHECK (quantity >= 1),
  total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
  status      TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'cancelled', 'refunded', 'checked_in')),
  charge_id   TEXT,
  created_at  TEXT NOT NULL,
  expires_at  TEXT,                                         -- an unpaid booking stops holding seats at this time
  refund_cents INTEGER CHECK (refund_cents IS NULL OR refund_cents >= 0), -- money returned, whole cents
  refund_id   TEXT                                          -- the payment provider's id for the refund
);

-- Build 8: people waiting for seats in a sold-out tier, in the order they joined (rowid order).
-- 'offered' means seats are being held for them in a pending booking (booking_reference),
-- and the offer runs out at offer_expires_at.
CREATE TABLE IF NOT EXISTS waitlist_entries (
  id                TEXT PRIMARY KEY,
  event_id          TEXT NOT NULL REFERENCES events (id),
  tier_id           TEXT NOT NULL REFERENCES ticket_tiers (id),
  user_id           TEXT NOT NULL,
  quantity          INTEGER NOT NULL CHECK (quantity >= 1),
  status            TEXT NOT NULL CHECK (status IN ('waiting', 'offered', 'claimed', 'expired', 'left')),
  joined_at         TEXT NOT NULL,
  booking_reference TEXT,
  offer_expires_at  TEXT
);

CREATE INDEX IF NOT EXISTS idx_tiers_event ON ticket_tiers (event_id);
CREATE INDEX IF NOT EXISTS idx_bookings_user ON bookings (user_id);
CREATE INDEX IF NOT EXISTS idx_waitlist_tier ON waitlist_entries (tier_id, status);
CREATE INDEX IF NOT EXISTS idx_waitlist_user ON waitlist_entries (user_id);
-- The database itself refuses a second active entry for the same person and tier.
CREATE UNIQUE INDEX IF NOT EXISTS idx_waitlist_one_active
  ON waitlist_entries (tier_id, user_id) WHERE status IN ('waiting', 'offered');

-- Build 9: one independently checkable ticket for each purchased ticket.
CREATE TABLE IF NOT EXISTS tickets (
  id                TEXT PRIMARY KEY,
  booking_reference TEXT NOT NULL REFERENCES bookings (reference),
  status            TEXT NOT NULL DEFAULT 'valid'
                    CHECK (status IN ('valid', 'checked_in')),
  created_at        TEXT NOT NULL,
  checked_in_at     TEXT
);

CREATE INDEX IF NOT EXISTS idx_tickets_booking
  ON tickets (booking_reference);

  