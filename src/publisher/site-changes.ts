// Settings and menus are published like any other change: each save records a numbered site
// operation, so the Publisher applies them in order with every other change. The operation holds the
// complete public settings (or both menus) as read around the save, plus the groups (or menu
// locations) this save changed. Applying it overwrites only those groups on the public copy, so two
// saves racing on different groups cannot put back each other's older values; the full copy is the
// base only when the public site has no settings yet.

import { readAllSettings, type SettingsGroup, type SettingsGroups } from "../db/settings";
import type { MenuLink } from "../render/types";
import { randomId } from "../lib/crypto";
import { publicEmailSettings, publicIntegrationSettings } from "../render/input";
import { recordOp, type RecordedOp } from "./ops";

/**
 * Groups whose values reach visitors, or (security) the admin address in the live pointer. Email and
 * integrations publish only their public parts: whether the contact form is on, and the support button.
 */
const PUBLISHED_GROUPS: ReadonlySet<SettingsGroup> = new Set(["general", "reading", "seo", "appearance", "security", "email", "integrations", "privacy"]);

/** What one save of the Appearance screen changed. A part it left alone is absent. */
export interface AppearanceChange extends Partial<Pick<SettingsGroups, "appearance" | "reading">> {
  menus: Partial<Record<"header" | "footer", MenuLink[]>>;
}

/** One operation for everything a save of the Appearance screen changed, so visitors get all of it in one site version. */
export async function appearanceChange(db: D1Database, { menus, ...groups }: AppearanceChange, userId: string, paginationChanged: boolean): Promise<RecordedOp> {
  const locations = Object.keys(menus) as ("header" | "footer")[];
  // A save of one menu alone is recorded as the Menus endpoint records it, so the list of site versions names it.
  if (!Object.keys(groups).length && locations.length === 1) return menusChange(db, locations[0]!, menus[locations[0]!]!, userId);
  const { security, email, integrations, general, reading, seo, appearance, privacy } = { ...(await readAllSettings(db)), ...groups };
  return recordOp(
    db,
    { kind: "settings", designOnly: !paginationChanged, settings: { general, reading, seo, appearance, email: publicEmailSettings(email), integrations: publicIntegrationSettings(integrations), privacy }, adminPath: security.adminPath, groups: Object.keys(groups) as SettingsGroup[], ...(locations.length ? { menus } : {}) },
    `settings:${randomId()}`,
    userId,
  );
}

export async function settingsChange<G extends SettingsGroup>(db: D1Database, group: G, value: SettingsGroups[G], userId: string, alsoChanged: Partial<SettingsGroups> = {}): Promise<RecordedOp> {
  if (!PUBLISHED_GROUPS.has(group)) return { statements: [], jobId: null };
  const current = await readAllSettings(db);
  const next = { ...current, ...alsoChanged, [group]: value } as SettingsGroups;
  const titleOnly = group === "general" && Object.keys(alsoChanged).length === 0 &&
    (Object.keys({ ...current.general, ...next.general }) as (keyof typeof current.general)[])
      .every((key) => key === "title" || JSON.stringify(current.general[key]) === JSON.stringify(next.general[key]));
  const { general, reading, seo, appearance, security, email, integrations, privacy } = next;
  const groups = [...new Set([group, ...(Object.keys(alsoChanged) as SettingsGroup[])])].filter((changed) => PUBLISHED_GROUPS.has(changed));
  return recordOp(db, { kind: "settings", ...(titleOnly ? { titleOnly: true } : {}), ...(group === "appearance" && groups.length === 1 ? { designOnly: true } : {}), settings: { general, reading, seo, appearance, email: publicEmailSettings(email), integrations: publicIntegrationSettings(integrations), privacy }, adminPath: security.adminPath, groups }, `settings:${randomId()}`, userId);
}

export async function menusChange(db: D1Database, location: "header" | "footer", items: MenuLink[], userId: string): Promise<RecordedOp> {
  const { results } = await db.prepare("SELECT location, items_json FROM menus").all<{ location: string; items_json: string }>();
  const menus = { header: [] as MenuLink[], footer: [] as MenuLink[] };
  for (const row of results) if (row.location === "header" || row.location === "footer") menus[row.location] = JSON.parse(row.items_json) as MenuLink[];
  menus[location] = items;
  return recordOp(db, { kind: "menus", menus, locations: [location] }, `menus:${randomId()}`, userId);
}
