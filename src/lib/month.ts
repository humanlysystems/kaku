// Calendar months in the site's time zone, for the "This month" counts on Settings › Email. A month
// starts at local midnight on the 1st, so a message sent late on the 31st in the site's zone counts
// in that month even when it is already the 1st in UTC.

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function zonedParts(instant: number, timeZone: string): ZonedParts {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(instant));
  const value = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((part) => part.type === type)?.value ?? "0");
  return { year: value("year"), month: value("month"), day: value("day"), hour: value("hour"), minute: value("minute"), second: value("second") };
}

/** How far the zone's wall clock is ahead of UTC at this instant, in milliseconds. */
function zoneOffsetMs(instant: number, timeZone: string): number {
  const local = zonedParts(instant, timeZone);
  const asUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/** A zone name Intl does not know falls back to UTC rather than failing the count. */
export function knownZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone;
  } catch {
    return "UTC";
  }
}

/** "2026-12": the month the instant falls in, in the site's time zone. */
export function monthKey(timeZone: string, now: number = Date.now()): string {
  const local = zonedParts(now, knownZone(timeZone));
  return `${local.year}-${String(local.month).padStart(2, "0")}`;
}

/** The UTC ISO time at which the current month began in the site's time zone. */
export function monthStartIso(timeZone: string, now: number = Date.now()): string {
  const zone = knownZone(timeZone);
  const local = zonedParts(now, zone);
  const wallClockStart = Date.UTC(local.year, local.month - 1, 1);
  // The offset is read twice: once at a first guess and once at the corrected instant, so a summer
  // time change between the 1st and today does not shift the start by an hour.
  const firstGuess = wallClockStart - zoneOffsetMs(wallClockStart, zone);
  return new Date(wallClockStart - zoneOffsetMs(firstGuess, zone)).toISOString();
}

/** "2026-12-26": the day the instant falls on, in the site's time zone. */
export function dayKey(timeZone: string, now: number = Date.now()): string {
  const local = zonedParts(now, knownZone(timeZone));
  return `${local.year}-${String(local.month).padStart(2, "0")}-${String(local.day).padStart(2, "0")}`;
}

/**
 * How far the site's clock is ahead of UTC now, in whole minutes, for SQLite's date modifiers. Charts
 * group stored UTC times with today's offset, so a summer time change inside the window moves at most
 * the hour around midnight into the neighbouring day.
 */
export const zoneOffsetMinutes = (timeZone: string, now: number = Date.now()): number => Math.round(zoneOffsetMs(now, knownZone(timeZone)) / 60_000);
