const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');

describe('Conflict-Free Appointment Scheduler API', () => {
  let server;
  let baseUrl;
  let tomorrowDateStr;

  before(async () => {
    const app = createApp({
      dbPath: ':memory:',
      hostToken: 'host-secret',
      seed: true,
    });
    server = app.server;
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
    tomorrowDateStr = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('lists timezone-aware slots for the seeded host', async () => {
    const res = await fetch(`${baseUrl}/api/hosts/alex-chen/slots?date=${tomorrowDateStr}`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.host.timezone, 'America/New_York');
    assert.equal(data.slots.length, 16); // 09:00 to 17:00 in 30-min increments
  });

  it('prevents concurrent double-booking using atomic transactions & unique index (409)', async () => {
    const slotsRes = await fetch(`${baseUrl}/api/hosts/alex-chen/slots?date=${tomorrowDateStr}`);
    const slotsData = await slotsRes.json();
    const openSlot = slotsData.slots.find((s) => !s.isBooked && !s.isPast);
    assert.ok(openSlot, 'Expected at least one open slot');

    // Fire 5 simultaneous booking requests for the exact same slot
    const responses = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        fetch(`${baseUrl}/api/bookings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            hostSlug: 'alex-chen',
            slotStartUtc: openSlot.slotStartUtc,
            guestName: `Guest ${idx}`,
            guestEmail: `guest${idx}@example.com`,
            guestTimezone: 'Europe/London',
          }),
        })
      )
    );

    const statuses = responses.map((r) => r.status);
    const createdCount = statuses.filter((s) => s === 201).length;
    const conflictCount = statuses.filter((s) => s === 409).length;

    assert.equal(createdCount, 1);
    assert.equal(conflictCount, 4);
  });

  it('rejects invalid timezone and past slots with 400 Bad Request', async () => {
    const badTz = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hostSlug: 'alex-chen',
        slotStartUtc: new Date(Date.now() + 172800000).toISOString(),
        guestName: 'Alice',
        guestEmail: 'alice@example.com',
        guestTimezone: 'Mars/Olympus_Mons',
      }),
    });
    assert.equal(badTz.status, 400);

    const pastSlot = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hostSlug: 'alex-chen',
        slotStartUtc: '2020-01-01T10:00:00.000Z',
        guestName: 'Alice',
        guestEmail: 'alice@example.com',
        guestTimezone: 'UTC',
      }),
    });
    assert.equal(pastSlot.status, 400);
  });

  it('enforces 403 Forbidden on host-only endpoints without x-host-token', async () => {
    const res = await fetch(`${baseUrl}/api/hosts/alex-chen/bookings`);
    assert.equal(res.status, 403);
  });

  it('allows host to cancel a booking and immediately frees the slot for re-booking', async () => {
    const slotsRes = await fetch(`${baseUrl}/api/hosts/alex-chen/slots?date=${tomorrowDateStr}`);
    const slotsData = await slotsRes.json();
    const openSlot = slotsData.slots.find((s) => !s.isBooked && !s.isPast);

    const book1 = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hostSlug: 'alex-chen',
        slotStartUtc: openSlot.slotStartUtc,
        guestName: 'First Guest',
        guestEmail: 'first@example.com',
        guestTimezone: 'UTC',
      }),
    });
    assert.equal(book1.status, 201);
    const { booking } = await book1.json();

    const cancelRes = await fetch(`${baseUrl}/api/bookings/${booking.id}`, {
      method: 'DELETE',
      headers: { 'x-host-token': 'host-secret' },
    });
    assert.equal(cancelRes.status, 200);

    // Slot can now be booked again because the unique index is partial (WHERE status = 'confirmed')
    const book2 = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hostSlug: 'alex-chen',
        slotStartUtc: openSlot.slotStartUtc,
        guestName: 'Second Guest',
        guestEmail: 'second@example.com',
        guestTimezone: 'UTC',
      }),
    });
    assert.equal(book2.status, 201);
  });
});
