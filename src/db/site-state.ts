// Site-wide values that are not settings (migration 0004): the time of the latest erase, and when
// each kind of owner notification last went out. Settings carry a schema and an admin page; these
// are bookkeeping that only the server writes.

import { nowIso } from "../lib/time";

/**
 * Set by Erase a person's data, and by the daily clean-up when it erases a comment visitors could once
 * see. Make live refuses a site version started before it, and the Publisher drops those versions.
 */
export const LAST_ERASE_KEY = "last_erase_at";
/** The address the site is at (src/address.ts). */
export const ADDRESS_KEY = "site_origin";
/** The watermark of one kind of owner notification. */
export const notifiedKey = (kind: string): string => `notified:${kind}`;

export async function readSiteState(db: D1Database, key: string): Promise<string | null> {
  return (await db.prepare("SELECT value FROM site_state WHERE key = ?").bind(key).first<{ value: string }>())?.value ?? null;
}

export const writeSiteStateStatement = (db: D1Database, key: string, value: string): D1PreparedStatement =>
  db.prepare("INSERT INTO site_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(key, value, nowIso());

/**
 * Replaces the value only if it is still the one the caller read (none, for a first claim). The
 * first claim is a plain insert, so of two runs racing on an empty row the primary key lets one
 * through; each claim after that compares and swaps. True when this caller took it.
 */
export async function claimSiteState(db: D1Database, key: string, expected: string | null, next: string): Promise<boolean> {
  const statement =
    expected === null
      ? db.prepare("INSERT INTO site_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO NOTHING").bind(key, next, nowIso())
      : db.prepare("UPDATE site_state SET value = ?, updated_at = ? WHERE key = ? AND value = ?").bind(next, nowIso(), key, expected);
  return ((await statement.run()).meta.changes ?? 0) === 1;
}
