// A person's unsaved Appearance changes as their theme preview draws them (migrations/0029).

import { nowIso } from "../lib/time";
import type { BuildInput } from "../render/input";
import type { Section, SettingsGroups } from "./settings";

export type SectionLook = Pick<Section, "path" | "layout" | "layoutOptions" | "perPage" | "showCovers" | "showExcerpts" | "showDates">;

/** The settings of one theme: a preview of any other theme does not use them. */
export interface AppearanceDraft {
  appearance: SettingsGroups["appearance"];
  sections: SectionLook[];
  menus: BuildInput["menus"];
}

export async function readAppearanceDraft(db: D1Database, userId: string): Promise<AppearanceDraft | null> {
  const row = await db.prepare("SELECT draft_json FROM appearance_drafts WHERE user_id = ?").bind(userId).first<{ draft_json: string }>();
  return row ? (JSON.parse(row.draft_json) as AppearanceDraft) : null;
}

export const keepAppearanceDraft = (db: D1Database, userId: string, draft: AppearanceDraft): Promise<D1Result> =>
  db
    .prepare("INSERT INTO appearance_drafts (user_id, draft_json, saved_at) VALUES (?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET draft_json = excluded.draft_json, saved_at = excluded.saved_at")
    .bind(userId, JSON.stringify(draft), nowIso())
    .run();

export const dropAppearanceDraft = (db: D1Database, userId: string): Promise<D1Result> => db.prepare("DELETE FROM appearance_drafts WHERE user_id = ?").bind(userId).run();
