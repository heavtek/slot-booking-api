const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { initDatabase, seedDemoData, bookSlotAtomic } = require('./db');
const { isValidTimeZone, generateHostSlotsForDate } = require('./timezone');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function serveHtml(res, filePath) {
  const html = fs.readFileSync(filePath, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(html),
  });
  res.end(html);
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function createApp({
  dbPath = ':memory:',
  hostToken = process.env.HOST_TOKEN || 'demo-host-token',
  seed = true,
} = {}) {
  const db = initDatabase(dbPath);
  if (seed) seedDemoData(db);

  const publicDir = path.join(__dirname, '..', 'public');

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = reqUrl.pathname;
    const method = req.method || 'GET';

    try {
      if (method === 'GET' && pathname === '/') {
        return serveHtml(res, path.join(publicDir, 'index.html'));
      }

      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, { ok: true });
      }

      // Host profile
      const hostMatch = pathname.match(/^\/api\/hosts\/([^/]+)$/);
      if (method === 'GET' && hostMatch) {
        const slug = decodeURIComponent(hostMatch[1]);
        const host = db.prepare('SELECT * FROM hosts WHERE slug = ?').get(slug);
        if (!host) return sendJson(res, 404, { error: 'Host not found.' });
        return sendJson(res, 200, { host });
      }

      // Available & booked slots for a date (YYYY-MM-DD in host's timezone)
      const slotsMatch = pathname.match(/^\/api\/hosts\/([^/]+)\/slots$/);
      if (method === 'GET' && slotsMatch) {
        const slug = decodeURIComponent(slotsMatch[1]);
        const host = db.prepare('SELECT * FROM hosts WHERE slug = ?').get(slug);
        if (!host) return sendJson(res, 404, { error: 'Host not found.' });

        const dateStr = reqUrl.searchParams.get('date');
        if (!dateStr) {
          return sendJson(res, 400, { error: 'Missing required ?date=YYYY-MM-DD parameter.' });
        }

        const rawSlots = generateHostSlotsForDate({
          dateStr,
          hostTimezone: host.timezone,
          workStartHour: host.work_start_hour,
          workEndHour: host.work_end_hour,
          slotDurationMin: host.slot_duration_min,
        });
        if (!rawSlots) {
          return sendJson(res, 400, { error: 'Invalid date format. Use YYYY-MM-DD.' });
        }

        const bookedRows = db
          .prepare("SELECT slot_start_utc FROM bookings WHERE host_id = ? AND status = 'confirmed'")
          .all(host.id);
        const bookedSet = new Set(bookedRows.map((r) => r.slot_start_utc));
        const nowMs = Date.now();

        const slots = rawSlots.map((s) => ({
          ...s,
          isBooked: bookedSet.has(s.slotStartUtc),
          isPast: new Date(s.slotStartUtc).getTime() <= nowMs,
        }));

        return sendJson(res, 200, { host, date: dateStr, slots });
      }

      // Create booking atomically
      if (method === 'POST' && pathname === '/api/bookings') {
        const body = await readJsonBody(req);
        const hostSlug = typeof body.hostSlug === 'string' ? body.hostSlug.trim() : '';
        const guestName = typeof body.guestName === 'string' ? body.guestName.trim() : '';
        const guestEmail = typeof body.guestEmail === 'string' ? body.guestEmail.trim() : '';
        const guestTimezone = typeof body.guestTimezone === 'string' ? body.guestTimezone.trim() : 'UTC';
        const slotStartRaw = typeof body.slotStartUtc === 'string' ? body.slotStartUtc.trim() : '';
        const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 300) : '';

        const host = db.prepare('SELECT * FROM hosts WHERE slug = ?').get(hostSlug);
        if (!host) return sendJson(res, 404, { error: 'Host not found.' });

        if (!guestName || guestName.length < 2) {
          return sendJson(res, 400, { error: 'guestName must be at least 2 characters.' });
        }
        if (!EMAIL_REGEX.test(guestEmail)) {
          return sendJson(res, 400, { error: 'Valid guestEmail is required.' });
        }
        if (!isValidTimeZone(guestTimezone)) {
          return sendJson(res, 400, { error: `Invalid IANA timezone: ${guestTimezone}` });
        }

        const slotDate = new Date(slotStartRaw);
        if (Number.isNaN(slotDate.getTime())) {
          return sendJson(res, 400, { error: 'Invalid slotStartUtc timestamp.' });
        }
        if (slotDate.getTime() <= Date.now()) {
          return sendJson(res, 400, { error: 'Cannot book a slot in the past.' });
        }

        const slotStartUtc = slotDate.toISOString();
        const result = bookSlotAtomic(db, {
          hostId: host.id,
          slotStartUtc,
          guestName,
          guestEmail,
          guestTimezone,
          notes,
        });

        if (!result.ok && result.conflict) {
          return sendJson(res, 409, {
            error: 'This time slot was just booked by someone else. Please pick another slot.',
          });
        }

        return sendJson(res, 201, { booking: result.booking });
      }

      // Host-protected: list all bookings
      const hostBookingsMatch = pathname.match(/^\/api\/hosts\/([^/]+)\/bookings$/);
      if (method === 'GET' && hostBookingsMatch) {
        if (req.headers['x-host-token'] !== hostToken) {
          return sendJson(res, 403, { error: 'Forbidden: valid x-host-token required.' });
        }
        const slug = decodeURIComponent(hostBookingsMatch[1]);
        const host = db.prepare('SELECT * FROM hosts WHERE slug = ?').get(slug);
        if (!host) return sendJson(res, 404, { error: 'Host not found.' });

        const bookings = db
          .prepare('SELECT * FROM bookings WHERE host_id = ? ORDER BY slot_start_utc ASC')
          .all(host.id);
        return sendJson(res, 200, { bookings });
      }

      // Host-protected: cancel booking (frees the slot)
      const cancelMatch = pathname.match(/^\/api\/bookings\/(\d+)$/);
      if (method === 'DELETE' && cancelMatch) {
        if (req.headers['x-host-token'] !== hostToken) {
          return sendJson(res, 403, { error: 'Forbidden: valid x-host-token required.' });
        }
        const id = Number(cancelMatch[1]);
        const result = db
          .prepare("UPDATE bookings SET status = 'cancelled' WHERE id = ? AND status = 'confirmed'")
          .run(id);
        if (result.changes === 0) {
          return sendJson(res, 404, { error: 'Active booking not found.' });
        }
        return sendJson(res, 200, { cancelled: true, id });
      }

      return sendJson(res, 404, { error: 'Not found.' });
    } catch (err) {
      if (err.message === 'INVALID_JSON') return sendJson(res, 400, { error: 'Invalid JSON body.' });
      if (err.message === 'PAYLOAD_TOO_LARGE') return sendJson(res, 413, { error: 'Payload too large.' });
      return sendJson(res, 500, { error: 'Internal server error.' });
    }
  });

  return { server, db };
}

module.exports = { createApp };
