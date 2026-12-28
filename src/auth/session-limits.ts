// How long a session lasts, chosen by an owner in Settings › Security: a time without activity, and a
// longest time in all. Both are read inside the statement that checks the session, so a limit an owner
// has just changed cannot race a check made with the old value.

import { SESSION } from "../config";
import { SQL_NOW } from "../lib/time";

/** The stored number when it is one of the choices; anything else, a missing row included, is the default. */
function limitSql(field: "sessionIdleMinutes" | "sessionMaxHours", choices: readonly number[], fallback: number): string {
  const stored = `(SELECT json_extract(value_json, '$.${field}') FROM settings WHERE key = 'security')`;
  return `(CASE WHEN ${stored} IN (${choices.join(", ")}) THEN ${stored} ELSE ${fallback} END)`;
}

export const IDLE_MINUTES_SQL = limitSql("sessionIdleMinutes", SESSION.idleMinuteChoices, SESSION.idleMinutes);
export const MAX_HOURS_SQL = limitSql("sessionMaxHours", SESSION.maxHourChoices, SESSION.maxHours);

/** The same rule for values read from settings: one of the choices, else the default. */
export const sessionLimitsOf = (stored: { sessionIdleMinutes?: unknown; sessionMaxHours?: unknown }) => ({
  sessionIdleMinutes: SESSION.idleMinuteChoices.find((minutes) => minutes === stored.sessionIdleMinutes) ?? SESSION.idleMinutes,
  sessionMaxHours: SESSION.maxHourChoices.find((hours) => hours === stored.sessionMaxHours) ?? SESSION.maxHours,
});

/**
 * Whether the row of `sessions` named `alias` is one that still signs its person in. The database's own
 * clock decides, as the statement runs: one that waited cannot count a session that ran out meanwhile.
 */
export const sessionOpen = (alias: string): string =>
  `${alias}.ended_at IS NULL AND ${alias}.expires_at > ${SQL_NOW}
   AND ${alias}.last_seen_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-' || ${IDLE_MINUTES_SQL} || ' minutes')
   AND ${alias}.created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-' || ${MAX_HOURS_SQL} || ' hours')`;

/**
 * Ends every session the current limits have already signed out. It runs before new limits are stored,
 * in the same batch: a longer limit would otherwise bring back a session that had run out.
 */
export const endLapsedSessionsStatement = (db: D1Database): D1PreparedStatement =>
  db.prepare(`UPDATE sessions SET ended_at = ${SQL_NOW} WHERE ended_at IS NULL AND NOT (${sessionOpen("sessions")})`);
