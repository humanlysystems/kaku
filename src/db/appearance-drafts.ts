// The unsaved Appearance changes a theme preview draws with (migrations/0032). An admin tab keeps one draft and each
// change adds a revision, so a second tab never replaces the first one's, and a page that is still loading gets the
// styles it was drawn for.

import { PREVIEW_DRAFTS } from "../config";
import { nowIso } from "../lib/time";
import type { BuildInput } from "../render/input";
import type { Section, SettingsGroups } from "./settings";

export type SectionLook = Pick<Section, "path" | "layout" | "layoutOptions" | "perPage" | "showCovers" | "showExcerpts" | "showDates">;

/** The settings of one theme. */
export interface AppearanceDraft {
  appearance: SettingsGroups["appearance"];
  sections: SectionLook[];
  menus: BuildInput["menus"];
}

/** Names one revision of one tab's draft. */
export interface DraftRef {
  id: string;
  revision: number;
}

/** The draft as it was at that revision, or null when it has expired, was dropped or is another person's. */
export async function readAppearanceDraft(db: D1Database, userId: string, { id, revision }: DraftRef): Promise<AppearanceDraft | null> {
  const row = await db.prepare("SELECT draft_json FROM appearance_previews WHERE user_id = ? AND draft_id = ? AND revision = ? AND expires_at > ?").bind(userId, id, revision, nowIso()).first<{ draft_json: string }>();
  return row ? (JSON.parse(row.draft_json) as AppearanceDraft) : null;
}

/** Adds a revision to the draft and returns its number. The person's oldest revisions and drafts beyond the limits go. */
export async function keepAppearanceDraft(db: D1Database, userId: string, id: string, draft: AppearanceDraft): Promise<number> {
  const expiresAt = new Date(Date.now() + PREVIEW_DRAFTS.keepMs).toISOString();
  const [added] = await db.batch<{ revision: number }>([
    db
      .prepare("INSERT INTO appearance_previews (user_id, draft_id, revision, draft_json, expires_at) SELECT ?1, ?2, COALESCE(MAX(revision), 0) + 1, ?3, ?4 FROM appearance_previews WHERE user_id = ?1 AND draft_id = ?2 RETURNING revision")
      .bind(userId, id, JSON.stringify(draft), expiresAt),
    db.prepare("DELETE FROM appearance_previews WHERE user_id = ?1 AND draft_id = ?2 AND revision <= (SELECT MAX(revision) FROM appearance_previews WHERE user_id = ?1 AND draft_id = ?2) - ?3").bind(userId, id, PREVIEW_DRAFTS.revisions),
    db
      .prepare("DELETE FROM appearance_previews WHERE user_id = ?1 AND draft_id NOT IN (SELECT draft_id FROM appearance_previews WHERE user_id = ?1 GROUP BY draft_id ORDER BY draft_id = ?2 DESC, MAX(expires_at) DESC LIMIT ?3)")
      .bind(userId, id, PREVIEW_DRAFTS.perPerson),
  ]);
  return added!.results[0]!.revision;
}

export const dropAppearanceDraft = (db: D1Database, userId: string, id: string): Promise<D1Result> => db.prepare("DELETE FROM appearance_previews WHERE user_id = ? AND draft_id = ?").bind(userId, id).run();

export const expiredDraftsStatement = (db: D1Database): D1PreparedStatement => db.prepare("DELETE FROM appearance_previews WHERE expires_at <= ?").bind(nowIso());
