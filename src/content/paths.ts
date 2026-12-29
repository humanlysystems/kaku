// Path ownership for entries' working copies. Posts, projects and pages share one flat address space,
// so an address is free only if no entry, section, redirect or reserved path holds it. Holds
// by publications are added by publishing, and let go by the Publisher once no kept site version needs them;
// this module covers what the editor needs: checking, claiming and releasing a working copy's path.

import { startsWithSql } from "../db/search";
import { isReservedPath, isValidSlug } from "../lib/paths";
import { readSettings } from "../db/settings";
import { PRIVACY_PATH } from "../render/privacy";
import type { Guard } from "../publisher/ops";

export type PathCheck = { ok: true } | { ok: false; reason: string; suggestion: string };

/** True while the generated privacy policy is on and `path` is its address. */
export const policyHolds = async (db: D1Database, path: string): Promise<boolean> => path === PRIVACY_PATH && (await readSettings(db, "privacy")).policy;

/** Why the privacy policy cannot be turned on: something the owner made already has its address. */
export async function privacyPathTaken(db: D1Database, adminPath: string): Promise<string | null> {
  const change = `${PRIVACY_PATH} is where the policy goes. Change that address first, then turn the policy on.`;
  if (adminPath === PRIVACY_PATH) return `The admin uses ${PRIVACY_PATH}. ${change}`;
  const sections = (await readSettings(db, "reading")).sections;
  if (sections.some((section) => section.path === PRIVACY_PATH)) return `A section uses ${PRIVACY_PATH}. ${change}`;
  // Only an entry that is, or is due to be, at the address counts. While an operation waits,
  // what visitors get can differ from the entry's own pointers, so the published state is asked as well. An entry that
  // has moved away still owns the address for its redirect, and the policy simply replaces that.
  const inUse = await db
    .prepare(
      `SELECT 1 FROM path_holds h WHERE h.path = ? AND (h.holder_kind = 'working'
         OR (h.holder_kind = 'publication' AND EXISTS (SELECT 1 FROM entries e WHERE h.holder_id IN (e.published_publication_id, e.scheduled_publication_id)))
         OR (h.holder_kind = 'publication' AND EXISTS (SELECT 1 FROM published_state s WHERE s.key LIKE 'entry:%' AND json_extract(s.value_json, '$') = h.holder_id))) LIMIT 1`,
    )
    .bind(PRIVACY_PATH)
    .first();
  return inUse ? `A page or post uses ${PRIVACY_PATH}. ${change}` : null;
}

/** Returns why the path is not free for this entry, or null when it is unowned or the entry's own. */
async function isFree(db: D1Database, path: string, entryId: string, adminPath: string): Promise<string | null> {
  if (isReservedPath(path, adminPath)) return "That address is reserved for the site itself.";
  if (await policyHolds(db, path)) return "The privacy policy uses that address.";
  const sections = (await readSettings(db, "reading")).sections;
  if (sections.some((section) => section.path === path)) return "A section list uses that address.";
  const owner = await db.prepare("SELECT owner_kind, owner_id FROM path_owners WHERE path = ?").bind(path).first<{ owner_kind: string; owner_id: string }>();
  if (owner?.owner_kind === "redirect") return "A redirect in Settings › Reading uses that address.";
  if (owner && !(owner.owner_kind === "entry" && owner.owner_id === entryId)) return "Another entry already uses that address.";
  return null;
}

/**
 * Why a new admin address would hide a page, section or redirect, or null when it is free. The
 * admin is served before public pages, so taking a page's address would make that page unreachable.
 */
export async function adminPathTaken(db: D1Database, adminPath: string): Promise<string | null> {
  if (await policyHolds(db, adminPath)) return "The privacy policy uses that address.";
  const sections = (await readSettings(db, "reading")).sections;
  if (sections.some((section) => section.path === adminPath || section.path.startsWith(`${adminPath}/`))) return "A section list uses that address.";
  const owner = await db.prepare(`SELECT 1 FROM path_owners WHERE path = ? OR ${startsWithSql("path")} LIMIT 1`).bind(adminPath, `${adminPath}/`).first();
  return owner ? "A page or post already uses that address." : null;
}

/** Checks a slug for an entry and suggests the next free one when it is taken. */
export async function checkSlug(db: D1Database, slug: string, entryId: string, adminPath: string): Promise<PathCheck> {
  if (!isValidSlug(slug)) return { ok: false, reason: "Use lowercase letters, digits and single hyphens.", suggestion: "" };
  const reason = await isFree(db, `/${slug}`, entryId, adminPath);
  if (!reason) return { ok: true };
  for (let suffix = 2; suffix < 200; suffix++) {
    const candidate = `${slug}-${suffix}`;
    if (!(await isFree(db, `/${candidate}`, entryId, adminPath))) return { ok: false, reason, suggestion: candidate };
  }
  return { ok: false, reason, suggestion: "" };
}

/**
 * Statements that move an entry's working-copy claim from `oldPath` to `newPath`. The claim insert
 * does nothing on conflict; the caller's entry update is guarded on owning the new path, so two
 * entries racing for one address cannot both get it.
 */
export function moveClaimStatements(db: D1Database, entryId: string, oldPath: string | null, newPath: string): D1PreparedStatement[] {
  const statements = [
    db.prepare("INSERT INTO path_owners (path, match, owner_kind, owner_id) VALUES (?, 'exact', 'entry', ?) ON CONFLICT (path) DO NOTHING").bind(newPath, entryId),
    db.prepare("INSERT INTO path_holds (path, holder_kind, holder_id) VALUES (?, 'working', ?) ON CONFLICT DO NOTHING").bind(newPath, entryId),
  ];
  if (oldPath && oldPath !== newPath) statements.push(...releaseWorkingStatements(db, entryId, oldPath));
  return statements;
}

/** Drops the working copy's hold on a path, and the ownership too once nothing else holds it. */
export function releaseWorkingStatements(db: D1Database, entryId: string, path: string): D1PreparedStatement[] {
  return [
    db.prepare("DELETE FROM path_holds WHERE path = ? AND holder_kind = 'working' AND holder_id = ?").bind(path, entryId),
    db.prepare("DELETE FROM path_owners WHERE path = ? AND owner_kind = 'entry' AND owner_id = ? AND NOT EXISTS (SELECT 1 FROM path_holds WHERE path = ?)").bind(path, entryId, path),
  ];
}

/**
 * Drops every working-copy hold an entry has, and the ownerships nothing else holds. Used when an
 * entry goes to the trash: a save that moved its address after the caller read the row leaves its hold on
 * a path the caller never saw, so the release goes by entry rather than by path. Both run only while `guard` holds.
 */
export function releaseAllWorkingStatements(db: D1Database, entryId: string, guard: Guard): D1PreparedStatement[] {
  return [
    db.prepare(`DELETE FROM path_holds WHERE holder_kind = 'working' AND holder_id = ? AND ${guard.sql}`).bind(entryId, ...guard.binds),
    db.prepare(`DELETE FROM path_owners WHERE owner_kind = 'entry' AND owner_id = ? AND NOT EXISTS (SELECT 1 FROM path_holds h WHERE h.path = path_owners.path) AND ${guard.sql}`).bind(entryId, ...guard.binds),
  ];
}
