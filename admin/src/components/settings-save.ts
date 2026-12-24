// Saving part of what a screen shows. Only the changed fields go to the server, each with the value the
// screen was opened with, so a tab left open neither undoes another person's change nor hides that
// there was one: the server refuses a field that has changed since (src/api/settings.ts, overStored).

import { api } from "../api";
import { session } from "../session";
import type { SettingsGroups } from "./settings-types";

/** The fields of `wanted` that differ from what the screen was opened with. */
export const changedFields = <T extends object>(shown: T, wanted: Partial<T>): Partial<T> =>
  Object.fromEntries(Object.entries(wanted).filter(([field, value]) => JSON.stringify(value) !== JSON.stringify(shown[field as keyof T]))) as Partial<T>;

/** The body of a save: the changed fields, and under `was` the values they had when the screen was opened. */
export function changesFrom<T extends object>(shown: T, wanted: Partial<T>): Partial<T> & { was: Partial<T> } {
  const changed = changedFields(shown, wanted);
  return { ...changed, was: Object.fromEntries(Object.keys(changed).map((field) => [field, shown[field as keyof T] ?? null])) as Partial<T> };
}

/**
 * Saves what changed in one settings group and returns the whole group as stored. Only the fields sent
 * move on in `shown`: another person's change to a different field may have come back too, and while
 * the screen still shows the old value, counting the new one as seen would let the next save undo it.
 */
export async function saveSettings<G extends keyof SettingsGroups>(group: G, shown: SettingsGroups[G], wanted: Partial<SettingsGroups[G]>): Promise<SettingsGroups[G]> {
  const body = changesFrom(shown, wanted);
  const { settings } = await api.put<{ settings: SettingsGroups[G] }>(`/settings/${group}`, body);
  for (const field of Object.keys(body.was) as (keyof SettingsGroups[G])[]) shown[field] = settings[field];
  // Publishing and Notes choose dates in the site's zone; keep the copy read at sign-in in step at once.
  if (group === "general") session.siteTimeZone = (settings as SettingsGroups["general"]).timeZone || session.siteTimeZone;
  return settings;
}
