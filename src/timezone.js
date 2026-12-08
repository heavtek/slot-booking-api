/**
 * Timezone-safe date & slot utilities built on standard Intl.DateTimeFormat.
 * All bookings are persisted in UTC ISO-8601; display & working hours respect IANA timezones.
 */

function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz.trim()) return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns the offset in minutes between UTC and `timeZone` at `utcDate`.
 * Positive means ahead of UTC (e.g. +120 for UTC+2), negative means behind (e.g. -300 for EST).
 */
function getTimeZoneOffsetMinutes(utcDate, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(utcDate);

  const map = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = Number(p.value);
  }
  const hour = map.hour === 24 ? 0 : map.hour;
  const asUtc = Date.UTC(map.year, map.month - 1, map.day, hour, map.minute, map.second);
  return Math.round((asUtc - utcDate.getTime()) / 60000);
}

/**
 * Converts a wall-clock date/time in `timeZone` to a UTC Date.
 */
function zonedWallTimeToUtc(year, month, day, hour, minute, timeZone) {
  const naiveUtc = new Date(Date.UTC(year, month - 1, day, hour, minute, 0, 0));
  const offset1 = getTimeZoneOffsetMinutes(naiveUtc, timeZone);
  const adjusted = new Date(naiveUtc.getTime() - offset1 * 60000);
  const offset2 = getTimeZoneOffsetMinutes(adjusted, timeZone);
  if (offset2 !== offset1) {
    return new Date(naiveUtc.getTime() - offset2 * 60000);
  }
  return adjusted;
}

/**
 * Generates slots for a YYYY-MM-DD date in the host's IANA timezone.
 */
function generateHostSlotsForDate({
  dateStr,
  hostTimezone,
  workStartHour = 9,
  workEndHour = 17,
  slotDurationMin = 30,
}) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const slots = [];
  for (let mins = workStartHour * 60; mins < workEndHour * 60; mins += slotDurationMin) {
    const hour = Math.floor(mins / 60);
    const minute = mins % 60;
    const utcDate = zonedWallTimeToUtc(year, month, day, hour, minute, hostTimezone);
    slots.push({
      slotStartUtc: utcDate.toISOString(),
      hostLocalTime: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    });
  }
  return slots;
}

module.exports = {
  isValidTimeZone,
  zonedWallTimeToUtc,
  generateHostSlotsForDate,
};
