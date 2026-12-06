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
  held        INTEGER NOT NULL DEFAULT 0,                   -- seats held for waitlist offers
  -- The safety net for overselling: sold + held can never go below 0 or above capacity.
  CHECK (sold >= 0 AND held >= 0 AND sold + held <= capacity)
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
  expires_at    TEXT,                                       -- an unpaid booking is released after this time
  cancel_reason TEXT,                                       -- 'expired' when the hold ran out
  refund_cents  INTEGER NOT NULL DEFAULT 0 CHECK (refund_cents >= 0),
  checked_in_at TEXT,                                       -- when the ticket was scanned at the door
  checked_in_by TEXT,                                       -- which staff member scanned it
  created_at  TEXT NOT NULL
);

-- Which staff accounts may check tickets in for which event (the organizer assigns them).
CREATE TABLE IF NOT EXISTS staff_assignments (
  event_id   TEXT NOT NULL REFERENCES events (id),
  user_id    TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (event_id, user_id)
);

-- People waiting for a sold-out tier. 'offered' means seats are being HELD for them until offer_expires_at.
CREATE TABLE IF NOT EXISTS waitlist_entries (
  id               TEXT PRIMARY KEY,
  tier_id          TEXT NOT NULL REFERENCES ticket_tiers (id),
  event_id         TEXT NOT NULL REFERENCES events (id),
  user_id          TEXT NOT NULL,
  quantity         INTEGER NOT NULL CHECK (quantity >= 1 AND quantity <= 10),
  status           TEXT NOT NULL CHECK (status IN ('waiting', 'offered', 'accepted', 'expired', 'left')),
  offer_expires_at TEXT,
  booking_reference TEXT,
  created_at       TEXT NOT NULL
);
-- One person can be on a tier's active waitlist only once, even if two requests arrive together.
CREATE UNIQUE INDEX IF NOT EXISTS idx_waitlist_one_active ON waitlist_entries (tier_id, user_id) WHERE status IN ('waiting', 'offered');
CREATE INDEX IF NOT EXISTS idx_waitlist_tier ON waitlist_entries (tier_id, status);

CREATE INDEX IF NOT EXISTS idx_tiers_event ON ticket_tiers (event_id);
CREATE INDEX IF NOT EXISTS idx_bookings_user ON bookings (user_id);
