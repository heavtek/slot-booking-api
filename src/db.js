const { DatabaseSync } = require('node:sqlite');

function initDatabase(dbPath = ':memory:') {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 3000;

    CREATE TABLE IF NOT EXISTS hosts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      timezone TEXT NOT NULL,
      slot_duration_min INTEGER NOT NULL DEFAULT 30,
      work_start_hour INTEGER NOT NULL DEFAULT 9,
      work_end_hour INTEGER NOT NULL DEFAULT 17
    );

    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      host_id INTEGER NOT NULL,
      slot_start_utc TEXT NOT NULL,
      guest_name TEXT NOT NULL,
      guest_email TEXT NOT NULL,
      guest_timezone TEXT NOT NULL,
      notes TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'confirmed',
      created_at TEXT NOT NULL,
      FOREIGN KEY (host_id) REFERENCES hosts(id) ON DELETE CASCADE
    );

    -- Prevents double-booking at the database level while allowing cancelled slots to be re-booked.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_active_slot
      ON bookings(host_id, slot_start_utc)
      WHERE status = 'confirmed';
  `);
  return db;
}

function seedDemoData(db) {
  const existing = db.prepare('SELECT COUNT(*) AS count FROM hosts').get();
  if (existing.count > 0) {
    return { seeded: false };
  }

  const hostResult = db
    .prepare(
      `INSERT INTO hosts (slug, name, role, timezone, slot_duration_min, work_start_hour, work_end_hour)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run('alex-chen', 'Alex Chen', 'Staff Backend Engineer — 30m Intro Call', 'America/New_York', 30, 9, 17);

  const hostId = Number(hostResult.lastInsertRowid);

  // Seed 2 confirmed bookings for tomorrow (UTC 14:00 and 15:30)
  const tomorrow = new Date(Date.now() + 86400000);
  const y = tomorrow.getUTCFullYear();
  const m = tomorrow.getUTCMonth();
  const d = tomorrow.getUTCDate();

  const samples = [
    {
      slot: new Date(Date.UTC(y, m, d, 14, 0, 0)).toISOString(),
      name: 'Maya Patel',
      email: 'maya@example.com',
      tz: 'America/Los_Angeles',
      notes: 'System design chat',
    },
    {
      slot: new Date(Date.UTC(y, m, d, 15, 30, 0)).toISOString(),
      name: 'Liam Novak',
      email: 'liam@example.com',
      tz: 'Europe/Berlin',
      notes: 'Architecture review',
    },
  ];

  const insertBooking = db.prepare(
    `INSERT INTO bookings (host_id, slot_start_utc, guest_name, guest_email, guest_timezone, notes, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'confirmed', ?)`
  );

  for (const s of samples) {
    insertBooking.run(hostId, s.slot, s.name, s.email, s.tz, s.notes, new Date().toISOString());
  }

  return { seeded: true };
}

/**
 * Atomically books a slot inside a BEGIN IMMEDIATE transaction.
 * Guarantees no two concurrent requests can book the same (host_id, slot_start_utc).
 */
function bookSlotAtomic(db, { hostId, slotStartUtc, guestName, guestEmail, guestTimezone, notes }) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = db
      .prepare(
        `INSERT INTO bookings (host_id, slot_start_utc, guest_name, guest_email, guest_timezone, notes, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'confirmed', ?)`
      )
      .run(hostId, slotStartUtc, guestName, guestEmail, guestTimezone, notes || '', new Date().toISOString());

    const created = db
      .prepare('SELECT * FROM bookings WHERE id = ?')
      .get(Number(result.lastInsertRowid));
    db.exec('COMMIT');
    return { ok: true, booking: created };
  } catch (err) {
    db.exec('ROLLBACK');
    if (String(err.message).includes('UNIQUE constraint failed')) {
      return { ok: false, conflict: true };
    }
    throw err;
  }
}

module.exports = {
  initDatabase,
  seedDemoData,
  bookSlotAtomic,
};
