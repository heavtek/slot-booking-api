# SlotLock — Conflict-Free Appointment Scheduler

A Calendly-style booking system built with Node.js and SQLite to showcase **full-stack data integrity**, **concurrency-safe database transactions**, and **timezone-safe date handling**.

## Quick Start (10 Seconds)

```bash
npm start
# Open http://localhost:3002
```

Pre-seeded with host **Alex Chen** (`America/New_York`) and sample bookings so you can test slot selection, timezone conversion, and host cancellation immediately.

Run the integration test suite (including a 5-way concurrent double-booking race test):

```bash
npm test
```

## Architecture

```mermaid
sequenceDiagram
  participant G1 as Guest A
  participant G2 as Guest B
  participant API as Node API
  participant DB as SQLite (WAL + Partial Unique Index)

  G1->>API: POST /api/bookings (slot T)
  G2->>API: POST /api/bookings (slot T)
  API->>DB: BEGIN IMMEDIATE + INSERT (G1)
  DB-->>API: 201 Created
  API->>DB: BEGIN IMMEDIATE + INSERT (G2)
  DB-->>API: SQLITE_CONSTRAINT_UNIQUE
  API-->>G2: 409 Conflict
```

### Key Features
- **Database-Level Double-Booking Prevention**: Uses a partial unique index `UNIQUE(host_id, slot_start_utc) WHERE status = 'confirmed'` inside `BEGIN IMMEDIATE` transactions.
- **Timezone-Safe Slot Generation**: Computes host working hours in any IANA timezone using `Intl.DateTimeFormat` (DST-safe), stores everything in UTC ISO-8601, and renders in the guest's detected timezone.
- **Slot Reclamation on Cancel**: Cancelling a booking updates `status = 'cancelled'`, preserving audit history while immediately freeing the slot for re-booking.

## Screenshots

> Start the server (`npm start`) and capture:
> 1. `docs/booking-ui.png` — Guest slot picker with timezone selector & booked/open states
> 2. `docs/host-view.png` — Demo Host View showing confirmed/cancelled bookings

## Trade-offs & What I'd Improve at Scale

| Area | Current Choice | At Scale |
| :--- | :--- | :--- |
| **Concurrency Lock** | SQLite `BEGIN IMMEDIATE` + partial unique index | PostgreSQL `EXCLUDE USING gist` range constraints (supports variable-length meetings) |
| **Notifications** | Synchronous API response | Transactional outbox pattern -> async worker for email/ICS calendar invites |
| **Availability Rules** | Fixed daily `work_start_hour` / `work_end_hour` | Per-weekday availability rules + Google/Outlook Calendar free-busy sync |
