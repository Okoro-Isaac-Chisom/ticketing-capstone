import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

// Open (or create) a SQLite database and make sure the tables exist.
// Use ':memory:' for a throw-away database (tests, demos).
export function openDatabase(file) {
  if (file !== ':memory:') mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON'); // SQLite ignores FOREIGN KEY unless you ask it to check them
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL'); // safer, faster writes for a file
  db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  migrate(db);
  return db;
}

// CREATE TABLE IF NOT EXISTS leaves an OLD table as it was. A database file made in
// Build 5 has a users table without password_hash, so we add the column here.
// (That table was always empty: nobody could sign up before Build 7.)
function migrate(db) {
  // Build 7
  ensureColumn(db, 'users', 'password_hash', "TEXT NOT NULL DEFAULT ''");
  // Build 8
  ensureColumn(db, 'ticket_tiers', 'held', 'INTEGER NOT NULL DEFAULT 0 CHECK (held >= 0)');
  ensureColumn(db, 'bookings', 'expires_at', 'TEXT');
  ensureColumn(db, 'bookings', 'cancel_reason', 'TEXT');
  ensureColumn(db, 'bookings', 'refund_cents', 'INTEGER NOT NULL DEFAULT 0 CHECK (refund_cents >= 0)');
  // Build 9
  ensureColumn(db, 'bookings', 'checked_in_at', 'TEXT');
  ensureColumn(db, 'bookings', 'checked_in_by', 'TEXT');
  // Unpaid bookings from before expiry existed would otherwise hold their seats forever.
  db.exec("UPDATE bookings SET expires_at = created_at WHERE status = 'pending' AND expires_at IS NULL");
}

// Add a column to an OLD table only if it is missing (CREATE TABLE IF NOT EXISTS never changes old tables).
function ensureColumn(db, table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!columns.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
